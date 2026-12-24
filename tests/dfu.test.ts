import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDfuSeFile, crc32Dfu, parseDfuSeTargets, parseDfuSuffix, validateV1Dfu, WebUsbDfuFlasher } from "@/lib/protocol/dfu";

function rehash(bytes: Uint8Array) {
  new DataView(bytes.buffer).setUint32(bytes.length - 4, crc32Dfu(bytes, bytes.length - 4), true);
  return bytes;
}

function twoTargets(secondAddress = 0x08001000) {
  const first = buildDfuSeFile(Uint8Array.of(1, 2, 3), 0x08000000);
  const second = buildDfuSeFile(Uint8Array.of(4, 5, 6), secondAddress);
  const combined = new Uint8Array(first.length + second.length - 27);
  combined.set(first.subarray(0, -16));
  combined.set(second.subarray(11), first.length - 16);
  combined[10] = 2;
  new DataView(combined.buffer).setUint32(6, combined.length, true);
  return rehash(combined);
}

describe("DFU protocol helpers", () => {
  afterEach(() => {
    Object.defineProperty(navigator, "usb", { configurable: true, value: undefined });
    vi.restoreAllMocks();
  });

  it("builds and parses a DfuSe file with valid CRC", () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5]);
    const dfu = buildDfuSeFile(payload, 0x08004000);
    const suffix = parseDfuSuffix(dfu);
    const targets = parseDfuSeTargets(dfu);

    expect(suffix.crcValid).toBe(true);
    expect(suffix.idVendor).toBe(0x28e9);
    expect(targets[0].address).toBe(0x08004000);
    expect([...targets[0].bytes]).toEqual([...payload]);
  });

  it("computes deterministic DFU CRC values", () => {
    const data = new TextEncoder().encode("123456789");
    // DFU retains the uncomplemented CRC-32 register.
    expect(crc32Dfu(data)).toBe(0x340bc6d9);
  });

  it("parses every target without skipping the second header", () => {
    expect(parseDfuSeTargets(twoTargets()).map((target) => [...target.bytes])).toEqual([[1, 2, 3], [4, 5, 6]]);
  });

  it.each([6, 277, 281, 289])("rejects inconsistent length/count at offset %i", (offset) => {
    const bytes = buildDfuSeFile(Uint8Array.of(1, 2, 3), 0x08000000);
    new DataView(bytes.buffer).setUint32(offset, 0xffffffff, true);
    expect(() => parseDfuSeTargets(rehash(bytes))).toThrow();
  });

  it("validates all ranges and rejects overlap before a write", () => {
    const input = { model: "v1" as const, kind: "firmware" as const, fileName: "Pinecil_EN.dfu", bytes: twoTargets() };
    expect(validateV1Dfu(input)).toHaveLength(2);
    expect(() => validateV1Dfu({ ...input, bytes: twoTargets(0x0801f800) })).toThrow(/permitted/);
    expect(() => validateV1Dfu({ ...input, bytes: twoTargets(0x08000001) })).toThrow(/overlap/);
    expect(() => validateV1Dfu({ ...input, model: "v2" })).toThrow(/V1/);
    expect(() => validateV1Dfu({ ...input, bytes: buildDfuSeFile(Uint8Array.of(1), 0x08000000, { altSetting: 1 }) })).toThrow(/permitted/);
  });

  it("rejects unrelated USB devices before opening or claiming them", async () => {
    const device = { vendorId: 0x1234, productId: 0x5678, open: vi.fn() };
    Object.defineProperty(navigator, "usb", { configurable: true, value: { requestDevice: vi.fn(async () => device) } });
    await expect(new WebUsbDfuFlasher().connect()).rejects.toThrow(/not a Pinecil V1/);
    expect(device.open).not.toHaveBeenCalled();
  });

  // A DfuSe bootloader over NOR flash that still holds the previous firmware:
  // writes can only clear bits, and block numbers advance by its transfer size.
  function mockBootloader({ transferSize = 2048, state = 2, resetOnLeave = false, failAt = Infinity } = {}) {
    const base = 0x08000000;
    const memory = new Uint8Array(128 * 1024);
    const log: string[] = [];
    let pointer = 0;
    let status = 0;
    let gone = false;
    let writes = 0;
    const configuration = Uint8Array.of(
      9, 2, 27, 0, 1, 1, 0, 0x80, 50,
      9, 4, 0, 0, 0, 0xfe, 1, 2, 0,
      9, 0x21, 0x0b, 0xff, 0, transferSize & 0xff, transferSize >> 8, 0x1a, 1
    );
    const device = {
      vendorId: 0x28e9, productId: 0x0189, opened: true, productName: "Pinecil DFU", serialNumber: "test",
      configuration: { interfaces: [{ interfaceNumber: 0, alternates: [{ alternateSetting: 0, interfaceClass: 0xfe, interfaceSubclass: 1 }] }] },
      open: vi.fn(async () => undefined), selectConfiguration: vi.fn(async () => undefined),
      claimInterface: vi.fn(async () => undefined), selectAlternateInterface: vi.fn(async () => undefined),
      releaseInterface: vi.fn(async () => undefined), close: vi.fn(async () => undefined),
      controlTransferOut: vi.fn(async ({ request, value }: { request: number; value: number }, data: ArrayBuffer) => {
        const bytes = new Uint8Array(data);
        const ok = { status: "ok" as const, bytesWritten: bytes.length };
        const stall = { status: "stall" as const, bytesWritten: 0 };
        if (request === 4) { if (state !== 10) return stall; state = 2; status = 0; log.push("clear"); return ok; }
        if (request === 6) { if (state === 10) return stall; state = 2; log.push("abort"); return ok; }
        if (request !== 1 || (state !== 2 && state !== 5)) return stall;
        if (!bytes.length) { log.push(`leave@${pointer.toString(16)}`); state = 7; gone = resetOnLeave; return ok; }
        if (value === 0) {
          const address = new DataView(data).getUint32(1, true);
          if (bytes[0] === 0x21) pointer = address;
          if (bytes[0] === 0x41) {
            const page = (address - base) & ~1023;
            memory.fill(0xff, page, page + 1024);
            log.push(`erase@${address.toString(16)}`);
          }
        } else {
          writes += 1;
          if (writes === failAt) { state = 10; status = 3; return ok; }
          const at = pointer - base + (value - 2) * transferSize;
          bytes.forEach((byte, index) => { memory[at + index] &= byte; });
          log.push("write");
        }
        state = 4;
        return ok;
      }),
      controlTransferIn: vi.fn(async ({ requestType }: { requestType: string }, length: number) => {
        if (requestType === "standard") return { status: "ok" as const, data: new DataView(configuration.slice(0, length).buffer) };
        if (gone) throw new Error("The device was disconnected.");
        const data = new DataView(new ArrayBuffer(6));
        data.setUint8(0, status);
        data.setUint8(4, state);
        if (state === 4) state = 5;
        return { status: "ok" as const, data };
      })
    };
    Object.defineProperty(navigator, "usb", { configurable: true, value: { requestDevice: vi.fn(async () => device), addEventListener: vi.fn(), removeEventListener: vi.fn() } });
    return { memory, log, device };
  }
  const firmware = (bytes: Uint8Array) => ({ model: "v1" as const, kind: "firmware" as const, fileName: "Pinecil_EN.dfu", bytes });
  const image = Uint8Array.from({ length: 5000 }, (_, index) => (index * 7) % 255);
  async function flash(bytes = buildDfuSeFile(image, 0x08000000)) {
    const flasher = new WebUsbDfuFlasher();
    flasher.onWillReset = vi.fn();
    await flasher.connect();
    return { flasher, outcome: await flasher.flash(firmware(bytes), () => undefined).catch((error: Error) => error) };
  }

  it.each([64, 1024, 2048])("erases and writes an intact image with a %i-byte transfer size", async (transferSize) => {
    const { memory, log } = mockBootloader({ transferSize });
    const { outcome } = await flash();
    expect(outcome).toMatchObject({ ok: true });
    expect(memory.slice(0, image.length)).toEqual(image);
    expect(log.filter((entry) => entry.startsWith("erase"))).toHaveLength(5);
    expect(memory[5 * 1024]).toBe(0);
    expect(log.lastIndexOf("erase@8001000")).toBeLessThan(log.indexOf("write"));
    expect(log.at(-1)).toBe("leave@8000000");
  });

  it("erases a page shared by two elements only once", async () => {
    const { memory, log } = mockBootloader();
    await flash(twoTargets(0x08000010));
    expect(log.filter((entry) => entry.startsWith("erase"))).toEqual(["erase@8000000"]);
    expect([...memory.slice(0, 3), ...memory.slice(16, 19)]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("reports success when the iron resets instead of answering the leave request", async () => {
    mockBootloader({ resetOnLeave: true });
    const { flasher, outcome } = await flash();
    expect(outcome).toMatchObject({ ok: true });
    expect(flasher.onWillReset).toHaveBeenCalledOnce();
  });

  it.each([[5, "abort"], [10, "clear"]])("recovers a bootloader left in state %i", async (state, action) => {
    const { log } = mockBootloader({ state });
    expect((await flash()).outcome).toMatchObject({ ok: true });
    expect(log[0]).toBe(action);
  });

  it("fails without expecting a reset when a write is rejected", async () => {
    const { log } = mockBootloader({ failAt: 3 });
    const { flasher, outcome } = await flash();
    expect(outcome).toBeInstanceOf(Error);
    expect(String(outcome)).toMatch(/status code 3/);
    expect(flasher.onWillReset).not.toHaveBeenCalled();
    expect(log.some((entry) => entry.startsWith("leave"))).toBe(false);
  });

  it("sends nothing when the image is outside the permitted region", async () => {
    const { device } = mockBootloader();
    expect(String((await flash(twoTargets(0x1ffff800))).outcome)).toMatch(/permitted/);
    expect(device.controlTransferOut).not.toHaveBeenCalled();
  });
});

import type { FlashInput, FlashProgress, FlashResult, FlashTarget, FlasherBackend } from "@/lib/types";
import { delay } from "@/lib/utils/delay";

const PINECIL_V1_VENDOR_ID = 0x28e9;
const PINECIL_V1_PRODUCT_ID = 0x0189;
const DFU_CLASS = 0xfe;
const DFU_SUBCLASS = 0x01;
const DFU_DETACH = 0;
const DFU_DNLOAD = 1;
const DFU_GETSTATUS = 3;
const DFU_CLRSTATUS = 4;
const DFU_ABORT = 6;
const STATE_IDLE = 2;
const STATE_DNLOAD_IDLE = 5;
const STATE_ERROR = 10;
const DFUSE_SET_ADDRESS = 0x21;
const DFUSE_ERASE_PAGE = 0x41;
// With the pointer set before every chunk, wBlockNum 2 always means "write at the
// pointer". Counting blocks up instead would make the address depend on the
// bootloader's own transfer size.
const DFUSE_POINTER_BLOCK = 2;
// The GD32VF103 bootloader advertises a wrong page size; the real one is 1 KiB
// (dfu-util carries the same correction).
export const V1_PAGE_SIZE = 1024;
const STATUS_TIMEOUT_MS = 10_000;
const MAX_POLL_DELAY_MS = 1000;
// Pinecil V1: 128 KiB internal flash; the last two pages hold logo/settings.
const FLASH_START = 0x08000000;
const LOGO_START = 0x0801f800;
const LOGO_SIZE = 1024;

function asArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

export interface DfuSuffix {
  bcdDevice: number;
  idProduct: number;
  idVendor: number;
  bcdDfu: number;
  suffixLength: number;
  crc: number;
  crcValid: boolean;
}

export interface DfuTargetImage {
  altSetting: number;
  address: number;
  bytes: Uint8Array;
}

export function crc32Dfu(bytes: Uint8Array, end = bytes.length): number {
  let crc = 0xffffffff;
  for (let index = 0; index < end; index += 1) {
    crc ^= bytes[index];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return crc >>> 0;
}

function readLe16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readLe32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function writeLe16(bytes: Uint8Array, offset: number, value: number) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

function writeLe32(bytes: Uint8Array, offset: number, value: number) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

export function parseDfuSuffix(bytes: Uint8Array): DfuSuffix {
  if (bytes.length < 16) {
    throw new Error("DFU file is too short to contain a suffix.");
  }
  const offset = bytes.length - 16;
  if (bytes[offset + 11] !== 16) throw new Error("Unsupported DFU suffix length.");
  if (bytes[offset + 8] !== 0x55 || bytes[offset + 9] !== 0x46 || bytes[offset + 10] !== 0x44) {
    throw new Error("DFU suffix signature is missing.");
  }
  const expectedCrc = readLe32(bytes, offset + 12);
  return {
    bcdDevice: readLe16(bytes, offset),
    idProduct: readLe16(bytes, offset + 2),
    idVendor: readLe16(bytes, offset + 4),
    bcdDfu: readLe16(bytes, offset + 6),
    suffixLength: bytes[offset + 11],
    crc: expectedCrc,
    crcValid: crc32Dfu(bytes, bytes.length - 4) === expectedCrc
  };
}

export function parseDfuSeTargets(bytes: Uint8Array): DfuTargetImage[] {
  if (bytes.length < 27) throw new Error("DfuSe file is truncated.");
  if (bytes[0] !== 0x44 || bytes[1] !== 0x66 || bytes[2] !== 0x75 || bytes[3] !== 0x53 || bytes[4] !== 0x65) {
    throw new Error("Only DfuSe .dfu files are supported.");
  }
  const targetCount = bytes[10];
  const imageEnd = bytes.length - 16;
  const declaredSize = readLe32(bytes, 6);
  // IronOS includes the suffix in dwImageSize; other DfuSe writers exclude it.
  if (bytes[5] !== 1 || (declaredSize !== bytes.length && declaredSize !== imageEnd)) {
    throw new Error("Invalid DfuSe version or image size.");
  }
  if (!targetCount) throw new Error("DfuSe file contains no targets.");
  const targets: DfuTargetImage[] = [];
  let offset = 11;

  for (let targetIndex = 0; targetIndex < targetCount; targetIndex += 1) {
    if (offset + 274 > imageEnd || new TextDecoder().decode(bytes.subarray(offset, offset + 6)) !== "Target") {
      throw new Error("DfuSe target header is missing or truncated.");
    }
    const altSetting = bytes[offset + 6];
    const targetSize = readLe32(bytes, offset + 266);
    const imageCount = readLe32(bytes, offset + 270);
    offset += 274;
    const targetEnd = offset + targetSize;
    if (targetEnd > imageEnd || !imageCount || imageCount > Math.floor(targetSize / 9)) {
      throw new Error("Invalid DfuSe target size or element count.");
    }

    for (let imageIndex = 0; imageIndex < imageCount; imageIndex += 1) {
      if (offset + 8 > targetEnd) throw new Error("DfuSe element header is truncated.");
      const address = readLe32(bytes, offset);
      const size = readLe32(bytes, offset + 4);
      offset += 8;
      if (!size || offset + size > targetEnd) throw new Error("DfuSe element data is empty or truncated.");
      targets.push({
        altSetting,
        address,
        bytes: bytes.slice(offset, offset + size)
      });
      offset += size;
    }

    if (offset !== targetEnd) throw new Error("DfuSe target size does not match its elements.");
  }
  if (offset !== imageEnd) throw new Error("DfuSe file has unaccounted target data.");
  return targets;
}

export function validateV1Dfu(input: FlashInput): DfuTargetImage[] {
  if (input.model !== "v1") throw new Error("DFU flashing requires Pinecil V1 firmware.");
  const suffix = parseDfuSuffix(input.bytes);
  if (!suffix.crcValid) throw new Error("DFU CRC check failed before flashing.");
  if (![PINECIL_V1_VENDOR_ID, 0xffff].includes(suffix.idVendor) ||
      ![PINECIL_V1_PRODUCT_ID, 0xffff].includes(suffix.idProduct)) {
    throw new Error("DFU file is for a different USB device.");
  }
  const targets = parseDfuSeTargets(input.bytes);
  const ordered = [...targets].sort((a, b) => a.address - b.address);
  for (const [index, target] of ordered.entries()) {
    const end = target.address + target.bytes.length;
    const validRange = input.kind === "bootLogo"
      ? ordered.length === 1 && target.address === LOGO_START && target.bytes.length === LOGO_SIZE
      : target.address >= FLASH_START && end <= LOGO_START;
    if (target.altSetting !== 0 || !validRange) throw new Error("DFU target is outside the permitted Pinecil V1 flash region.");
    const previous = ordered[index - 1];
    if (previous && previous.address + previous.bytes.length > target.address) throw new Error("DFU target images overlap.");
  }
  return targets;
}

export interface DfuSeBuildOptions {
  vendorId?: number;
  productId?: number;
  targetName?: string;
  altSetting?: number;
  bcdDevice?: number;
}

export function buildDfuSeFile(payload: Uint8Array, address: number, options: DfuSeBuildOptions = {}): Uint8Array {
  const vendorId = options.vendorId ?? PINECIL_V1_VENDOR_ID;
  const productId = options.productId ?? PINECIL_V1_PRODUCT_ID;
  const targetName = options.targetName ?? "@Internal Flash /0x08000000/128*001Kg";
  const altSetting = options.altSetting ?? 0;
  const bcdDevice = options.bcdDevice ?? 0xffff;
  const targetPrefixLength = 274;
  const suffixLength = 16;
  const total = 11 + targetPrefixLength + 8 + payload.length + suffixLength;
  const out = new Uint8Array(total);
  out.set(new TextEncoder().encode("DfuSe"), 0);
  out[5] = 0x01;
  writeLe32(out, 6, total);
  out[10] = 1;

  let offset = 11;
  out.set(new TextEncoder().encode("Target"), offset);
  out[offset + 6] = altSetting;
  out[offset + 7] = 1;
  const encodedTargetName = new TextEncoder().encode(targetName);
  out.set(encodedTargetName.slice(0, 255), offset + 11);
  writeLe32(out, offset + 266, payload.length + 8);
  writeLe32(out, offset + 270, 1);
  offset += targetPrefixLength;

  writeLe32(out, offset, address);
  writeLe32(out, offset + 4, payload.length);
  offset += 8;
  out.set(payload, offset);
  offset += payload.length;

  writeLe16(out, offset, bcdDevice);
  writeLe16(out, offset + 2, productId);
  writeLe16(out, offset + 4, vendorId);
  writeLe16(out, offset + 6, 0x011a);
  out[offset + 8] = 0x55;
  out[offset + 9] = 0x46;
  out[offset + 10] = 0x44;
  out[offset + 11] = suffixLength;
  writeLe32(out, offset + 12, crc32Dfu(out, out.length - 4));
  return out;
}

// Finds wTransferSize in the DFU functional descriptor (type 0x21).
export function parseDfuTransferSize(configuration: DataView): number | undefined {
  let offset = 0;
  while (offset + 2 <= configuration.byteLength) {
    const length = configuration.getUint8(offset);
    if (length < 2) return undefined;
    if (configuration.getUint8(offset + 1) === 0x21 && length >= 7 && offset + 7 <= configuration.byteLength) {
      return configuration.getUint16(offset + 5, true) || undefined;
    }
    offset += length;
  }
  return undefined;
}

// Every flash page touched by any element, each listed once so that elements
// sharing a page cannot erase each other.
export function pagesToErase(targets: DfuTargetImage[]): number[] {
  const pages = new Set<number>();
  for (const { address, bytes } of targets) {
    for (let page = address - (address % V1_PAGE_SIZE); page < address + bytes.length; page += V1_PAGE_SIZE) pages.add(page);
  }
  return [...pages].sort((a, b) => a - b);
}

export class WebUsbDfuFlasher implements FlasherBackend {
  private device?: USBDevice;
  private usb?: USB;
  private interfaceNumber = 0;
  private chunkSize = V1_PAGE_SIZE;
  private disconnectListener?: (event: Event) => void;
  onDisconnect: (source: WebUsbDfuFlasher) => void = () => undefined;
  onWillReset: (source: WebUsbDfuFlasher) => void = () => undefined;

  async connect(): Promise<FlashTarget> {
    if (!navigator.usb) throw new Error("WebUSB is not available in this browser.");
    this.usb = navigator.usb;
    this.device = await this.usb.requestDevice({
      filters: [{ vendorId: PINECIL_V1_VENDOR_ID, productId: PINECIL_V1_PRODUCT_ID }]
    });
    if (this.device.vendorId !== PINECIL_V1_VENDOR_ID || this.device.productId !== PINECIL_V1_PRODUCT_ID) {
      this.device = undefined;
      throw new Error("The selected USB device is not a Pinecil V1 bootloader.");
    }
    this.disconnectListener = (event) => {
      if ((event as Event & { device?: USBDevice }).device === this.device) this.onDisconnect(this);
    };
    (this.usb as unknown as EventTarget).addEventListener("disconnect", this.disconnectListener);
    if (!this.device.opened) await this.device.open();
    if (!this.device.configuration) await this.device.selectConfiguration(1);
    const dfuInterface = this.device.configuration?.interfaces.find((item) =>
      item.alternates.some((alt) => alt.alternateSetting === 0 && alt.interfaceClass === DFU_CLASS && alt.interfaceSubclass === DFU_SUBCLASS)
    );
    if (!dfuInterface) throw new Error("The selected USB device does not expose a DFU interface.");
    this.interfaceNumber = dfuInterface.interfaceNumber;
    await this.device.claimInterface(this.interfaceNumber);
    await this.device.selectAlternateInterface(this.interfaceNumber, 0);
    this.chunkSize = Math.min(V1_PAGE_SIZE, await this.readTransferSize() ?? V1_PAGE_SIZE);
    return {
      model: "v1",
      transport: "webusb-dfu",
      label: this.device.productName ?? "Pinecil V1 DFU",
      bootloader: "DFU",
      serial: this.device.serialNumber,
      connectedAt: new Date().toISOString()
    };
  }

  async flash(input: FlashInput, onProgress: (event: FlashProgress) => void): Promise<FlashResult> {
    if (!this.device) throw new Error("No DFU device is connected.");
    const targets = validateV1Dfu(input);

    const total = targets.reduce((sum, target) => sum + target.bytes.length, 0);
    const pages = pagesToErase(targets);
    onProgress({ phase: "flash", message: "Starting DFU download", current: 0, total });
    await this.returnToIdle();

    // Flash bits can only be programmed from 1 to 0, so every page has to be
    // erased first. The ROM bootloader does not do this by itself.
    onProgress({ phase: "flash", message: `Erasing ${pages.length} flash page(s)`, current: 0, total });
    for (const page of pages) await this.dfuseCommand(DFUSE_ERASE_PAGE, page);

    let written = 0;
    for (const target of targets) {
      for (let offset = 0; offset < target.bytes.length; offset += this.chunkSize) {
        const chunk = target.bytes.slice(offset, offset + this.chunkSize);
        const address = target.address + offset;
        await this.dfuseCommand(DFUSE_SET_ADDRESS, address);
        await this.sendDfuCommand(DFU_DNLOAD, DFUSE_POINTER_BLOCK, chunk);
        await this.waitUntilReady();
        written += chunk.length;
        onProgress({
          phase: "flash",
          message: `Writing 0x${address.toString(16).padStart(8, "0")}`,
          current: written,
          total,
          trace: true
        });
      }
    }

    // Every block has been acknowledged. Point the bootloader at the firmware and
    // ask it to start. It may reset with or without answering, so a lost reply
    // from here on is expected and is not a failed flash.
    await this.dfuseCommand(DFUSE_SET_ADDRESS, FLASH_START);
    this.onWillReset(this);
    try {
      await this.sendDfuCommand(DFU_DNLOAD, DFUSE_POINTER_BLOCK, new Uint8Array());
      await this.getStatus();
    } catch { /* The device has already left the bootloader. */ }
    onProgress({ phase: "verify", message: "DFU download complete", current: total, total, level: "success" });
    return {
      ok: true,
      message: "DFU transfer completed. If the iron does not restart, unplug it and plug it back in.",
      verifySummary: "The bootloader acknowledged every erase and write."
    };
  }

  async close(): Promise<void> {
    if (!this.device) return;
    if (this.usb && this.disconnectListener) {
      try {
        (this.usb as unknown as EventTarget).removeEventListener("disconnect", this.disconnectListener);
      } catch { /* ignore */ }
    }
    this.disconnectListener = undefined;
    try {
      await this.device.releaseInterface(this.interfaceNumber);
    } catch {
      // The device may already have reset after flashing.
    }
    await this.device.close().catch(() => undefined);
    this.device = undefined;
    this.usb = undefined;
  }

  private async readTransferSize(): Promise<number | undefined> {
    const read = async (length: number) => {
      const result = await this.device!.controlTransferIn(
        { requestType: "standard", recipient: "device", request: 6, value: 0x0200, index: 0 }, length
      );
      return result.status === "ok" ? result.data : undefined;
    };
    try {
      const head = await read(9);
      const full = head && head.byteLength >= 4 ? await read(head.getUint16(2, true)) : undefined;
      return full ? parseDfuTransferSize(full) : undefined;
    } catch {
      return undefined;
    }
  }

  private async dfuseCommand(command: number, address: number) {
    const data = new Uint8Array(5);
    data[0] = command;
    writeLe32(data, 1, address);
    await this.sendDfuCommand(DFU_DNLOAD, 0, data);
    await this.waitUntilReady();
  }

  private async sendDfuCommand(request: number, value: number, data: Uint8Array) {
    if (!this.device) throw new Error("No DFU device is connected.");
    const result = await this.device.controlTransferOut(
      {
        requestType: "class",
        recipient: "interface",
        request,
        value,
        index: this.interfaceNumber
      },
      asArrayBuffer(data)
    );
    if (result.status !== "ok" || result.bytesWritten !== data.length) throw new Error(`DFU command ${request} failed or was only partially transferred.`);
  }

  private async getStatus(): Promise<{ status: number; state: number; pollDelay: number } | undefined> {
    if (!this.device) throw new Error("No DFU device is connected.");
    const { data, status } = await this.device.controlTransferIn(
      { requestType: "class", recipient: "interface", request: DFU_GETSTATUS, value: 0, index: this.interfaceNumber }, 6
    );
    if (status === "stall") return undefined;
    if (status !== "ok" || !data || data.byteLength !== 6) throw new Error("Unable to read complete DFU status.");
    return {
      status: data.getUint8(0),
      pollDelay: data.getUint8(1) | (data.getUint8(2) << 8) | (data.getUint8(3) << 16),
      state: data.getUint8(4)
    };
  }

  // A previous interrupted attempt can leave the bootloader mid-download or in
  // its error state. Requests that do not fit the state are stalled.
  private async returnToIdle() {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const current = await this.getStatus();
      if (current?.state === STATE_IDLE) return;
      await this.sendDfuCommand(current?.state === STATE_ERROR ? DFU_CLRSTATUS : DFU_ABORT, 0, new Uint8Array());
    }
    throw new Error("The bootloader did not become idle. Unplug the iron, re-enter flash mode and try again.");
  }

  private async waitUntilReady() {
    const deadline = Date.now() + STATUS_TIMEOUT_MS;
    let stalls = 0;
    do {
      const current = await this.getStatus();
      // Some bootloaders stall a status request while they are busy.
      if (!current && ++stalls > 3) throw new Error("The bootloader stopped reporting its status.");
      if (current && current.status !== 0) throw new Error(`DFU reported status code ${current.status}.`);
      if (current?.state === STATE_IDLE || current?.state === STATE_DNLOAD_IDLE) return;
      await delay(Math.min(MAX_POLL_DELAY_MS, Math.max(5, current?.pollDelay ?? 0)));
    } while (Date.now() < deadline);
    throw new Error("DFU status polling timed out.");
  }

  async detach() {
    if (!this.device) return;
    await this.sendDfuCommand(DFU_DETACH, 1000, new Uint8Array());
  }
}

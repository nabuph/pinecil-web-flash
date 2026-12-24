import { describe, expect, it } from "vitest";
import { BLE_BULK_SERVICE, decodeBinaryIdentifier, settingCharacteristicUuid } from "@/lib/ble/pinecil-ble";

describe("Pinecil BLE helpers", () => {
  it("uses the IronOS bulk service UUID", () => {
    expect(BLE_BULK_SERVICE).toBe("9eae1000-9d0d-48c5-aa55-33e27f9bc533");
  });

  it("builds setting characteristic UUIDs", () => {
    expect(settingCharacteristicUuid(37)).toBe("f6d70025-5a10-4eba-aa55-33e27f9bc533");
  });

  it("decodes binary identifiers as hex instead of text", () => {
    const view = new DataView(new Uint8Array([0xde, 0xad, 0xbe, 0xef]).buffer);
    expect(decodeBinaryIdentifier(view)).toBe("de:ad:be:ef");
  });
});

// Exercise the client through its public connection API, with no hardware.
import { afterEach, vi } from "vitest";
import { BLE_SETTINGS_SERVICE, BleUnitChangedError, BleWriteError, PinecilBleClient } from "@/lib/ble/pinecil-ble";
import { convertTemperature, makeBleDrafts, rebaseBleDrafts, stageBleDraft } from "@/lib/ble/settings";
import type { BleSettingDraft } from "@/lib/types";

const defaults: Record<number, number> = { 0: 320, 1: 150, 2: 5, 15: 0, 22: 420, 24: 0, 33: 0, 34: 26, 35: 1, 37: 1, 38: 1 };

function mockIron(overrides: Record<number, number> = {}) {
  const values = new Map(Object.entries({ ...defaults, ...overrides }).map(([id, value]) => [settingCharacteristicUuid(Number(id)), value]));
  const failedReads = new Set<string>();
  const writes: Array<{ uuid: string; value: number }> = [];
  let failWrite: string | undefined;
  let build = "v2.23";
  let active = 0;
  let maxActive = 0;
  const server = {
    connected: true,
    connect: vi.fn(async () => server),
    disconnect: vi.fn(() => { server.connected = false; }),
    getPrimaryService: vi.fn(async (service: string) => ({
      getCharacteristic: async (uuid: string) => ({
        readValue: async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await Promise.resolve();
          active -= 1;
          if (failedReads.has(uuid)) throw new Error("read failed");
          if (uuid === "9eae1003-9d0d-48c5-aa55-33e27f9bc533") return new DataView(new TextEncoder().encode(build).buffer);
          const view = new DataView(new ArrayBuffer(service === BLE_SETTINGS_SERVICE ? 2 : 56));
          view.setUint16(0, values.get(uuid) ?? 0, true);
          return view;
        },
        writeValue: async (buffer: ArrayBuffer) => {
          if (uuid === failWrite) throw new Error("connection lost");
          const value = new DataView(buffer).getUint16(0, true);
          writes.push({ uuid, value });
          values.set(uuid, value);
        }
      })
    }))
  };
  const device = Object.assign(new EventTarget(), { name: "Pinecil test", gatt: server });
  Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice: async () => device } });
  return { writes, failedReads, values, server, maxActive: () => maxActive, failWrite: (uuid: string) => { failWrite = uuid; }, build: (value: string) => { build = value; } };
}

async function connectClient() {
  const client = new PinecilBleClient();
  await client.connect();
  const snapshot = await client.snapshot();
  return { client, snapshot, drafts: makeBleDrafts(snapshot.settings) };
}

afterEach(() => {
  Object.defineProperty(navigator, "bluetooth", { configurable: true, value: undefined });
});

describe("Bluetooth settings safety", () => {
  it("marks failed reads unavailable and denies writes when access cannot be read", async () => {
    const iron = mockIron();
    iron.failedReads.add(settingCharacteristicUuid(0));
    iron.failedReads.add(settingCharacteristicUuid(37));
    const { client, snapshot } = await connectClient();
    expect(snapshot).toMatchObject({ readOnly: true, accessUnknown: true });
    expect(snapshot.settings.find((setting) => setting.id === 0)).toMatchObject({ value: undefined, writable: false, readError: expect.any(String) });
    expect(snapshot.settings.every((setting) => !setting.writable)).toBe(true);
    await expect(client.saveSettings()).rejects.toThrow(/access/);
    expect(iron.writes).toHaveLength(0);
  });

  it.each([NaN, Infinity, 320.5, -1, 65536])("rejects invalid value %s before any batch write", async (value) => {
    const iron = mockIron();
    const { client, drafts } = await connectClient();
    drafts[0] = { ...drafts[0], dirty: true, draftValue: 330 };
    drafts[1] = { ...drafts[1], dirty: true, draftValue: value };
    await expect(client.writeSettingDrafts(drafts)).rejects.toThrow();
    expect(iron.writes).toHaveLength(0);
  });

  it("rejects values absent from an option list", async () => {
    const iron = mockIron();
    const { client, drafts } = await connectClient();
    drafts[0] = { ...drafts[0], options: [{ value: 320, label: "320" }], dirty: true, draftValue: 321 };
    await expect(client.writeSettingDrafts(drafts)).rejects.toThrow(/invalid option/);
    expect(iron.writes).toHaveLength(0);
  });

  it("reports confirmed writes and the uncertain setting on partial failure", async () => {
    const iron = mockIron();
    const { client, drafts } = await connectClient();
    drafts[0] = { ...drafts[0], dirty: true, draftValue: 330 };
    drafts[1] = { ...drafts[1], dirty: true, draftValue: 160 };
    iron.failWrite(settingCharacteristicUuid(1));
    const error = await client.writeSettingDrafts(drafts).catch((error) => error);
    expect(error).toBeInstanceOf(BleWriteError);
    expect(error).toMatchObject({ applied: [{ id: 0, value: 330 }], uncertainId: 1 });
    expect(iron.writes).toHaveLength(1);
  });

  it("serializes snapshots, polling and writes and recovers the queue after errors", async () => {
    const iron = mockIron();
    const { client } = await connectClient();
    await Promise.all([client.snapshot(), client.readLiveTelemetry(), client.saveSettings()]);
    expect(iron.maxActive()).toBe(1);
    iron.failedReads.add("9eae1001-9d0d-48c5-aa55-33e27f9bc533");
    await expect(client.readLiveTelemetry()).rejects.toThrow();
    iron.failedReads.clear();
    await expect(client.readLiveTelemetry()).resolves.toHaveProperty("tipTempC");
  });

  it("rejects queued work after disconnect", async () => {
    const iron = mockIron();
    const { client } = await connectClient();
    const pending = client.saveSettings();
    client.disconnect();
    await expect(pending).rejects.toThrow(/not connected/);
    expect(iron.writes).toHaveLength(0);
  });
});

describe("temperature units", () => {
  const find = (drafts: BleSettingDraft[], id: number) => drafts.find((draft) => draft.id === id)!;
  const written = (iron: ReturnType<typeof mockIron>) => iron.writes.map(({ uuid, value }) => [parseInt(uuid.slice(4, 8), 16), value]);

  it.each([
    [0, 0, 10, 450], [0, 1, 50, 850], [1, 0, 10, 300], [1, 1, 50, 580]
  ])("limits setting %i in unit %i to %i-%i", async (id, unit, min, max) => {
    mockIron({ 15: unit, 0: 200, 1: 200 });
    const { drafts } = await connectClient();
    expect(find(drafts, id)).toMatchObject({ min, max, unit: unit ? "°F" : "°C" });
    for (const bad of [min - 1, max + 1, NaN, 100.5]) expect(stageBleDraft(drafts, id, bad)).toBe(drafts);
    for (const good of [min, max]) expect(find(stageBleDraft(drafts, id, good), id)).toMatchObject({ draftValue: good, dirty: true });
  });

  it("keeps every temperature in range and reversible across unit changes", () => {
    for (const [id, max] of [[0, 450], [1, 300]]) {
      for (let celsius = 10; celsius <= max; celsius += 1) {
        const fahrenheit = convertTemperature(id, celsius, "°C", "°F");
        expect(fahrenheit).toBeGreaterThanOrEqual(50);
        expect(fahrenheit).toBeLessThanOrEqual(id ? 580 : 850);
        expect(convertTemperature(id, fahrenheit, "°F", "°C")).toBe(celsius);
      }
    }
    expect(convertTemperature(0, 850, "°F", "°C")).toBe(450);
    expect(convertTemperature(22, 0, "°C", "°F")).toBe(0);
  });

  it("restores the iron's exact value when a staged unit change is undone", async () => {
    mockIron({ 15: 1, 0: 850, 1: 301 });
    const { drafts } = await connectClient();
    const celsius = stageBleDraft(drafts, 15, 0);
    expect(find(celsius, 0)).toMatchObject({ draftValue: 450, max: 450, unit: "°C", dirty: true });
    const undone = stageBleDraft(celsius, 15, 1);
    expect(find(undone, 0).draftValue).toBe(850);
    expect(undone.some((draft) => draft.dirty)).toBe(false);
  });

  it("switches to °F before raising numbers, and to °C only after lowering them", async () => {
    const toF = mockIron();
    const first = await connectClient();
    await first.client.writeSettingDrafts(stageBleDraft(first.drafts, 15, 1));
    expect(written(toF)).toEqual([[15, 1], [0, 608], [1, 302], [22, 788]]);
    const toC = mockIron({ 15: 1, 0: 608, 1: 302, 22: 788 });
    const second = await connectClient();
    await second.client.writeSettingDrafts(stageBleDraft(second.drafts, 15, 0));
    expect(written(toC)).toEqual([[0, 320], [1, 150], [22, 420], [15, 0]]);
  });

  it("writes nothing when the unit was changed on the iron after staging", async () => {
    const iron = mockIron({ 15: 1, 0: 608, 1: 302 });
    const { client, drafts } = await connectClient();
    const staged = stageBleDraft(drafts, 0, 700);
    iron.values.set(settingCharacteristicUuid(15), 0);
    iron.values.set(settingCharacteristicUuid(0), 320);
    await expect(client.writeSettingDrafts(staged)).rejects.toBeInstanceOf(BleUnitChangedError);
    expect(iron.writes).toHaveLength(0);
    const refreshed = rebaseBleDrafts((await client.snapshot()).settings, staged);
    expect(find(refreshed, 0)).toMatchObject({ unit: "°C", draftValue: 371, max: 450 });
  });

  it.each([0, 1, 15, 22])("finishes an interrupted change to °C correctly when setting %i fails", async (failing) => {
    const iron = mockIron({ 15: 1, 0: 608, 1: 302, 22: 788 });
    const { client, drafts } = await connectClient();
    const staged = stageBleDraft(drafts, 15, 0);
    iron.failWrite(settingCharacteristicUuid(failing));
    const error = await client.writeSettingDrafts(staged).catch((caught) => caught) as BleWriteError;
    expect(error.uncertainId).toBe(failing);
    const applied = new Map(error.applied.map((entry) => [entry.id, entry.value]));
    const partly = staged.map((draft) => applied.has(draft.id) ? { ...draft, originalValue: applied.get(draft.id), dirty: false } : draft);
    iron.failWrite("");
    await client.writeSettingDrafts(rebaseBleDrafts((await client.snapshot()).settings, partly));
    expect([0, 1, 15, 22].map((id) => iron.values.get(settingCharacteristicUuid(id)))).toEqual([320, 150, 0, 420]);
  });

  it("hides temperatures when the unit cannot be read", async () => {
    const iron = mockIron();
    iron.failedReads.add(settingCharacteristicUuid(15));
    const { drafts } = await connectClient();
    expect(find(drafts, 0)).toMatchObject({ value: undefined, writable: false });
    expect(find(drafts, 2).writable).toBe(true);
  });

  it("offers only the choices the installed IronOS version supports", async () => {
    const iron = mockIron();
    iron.build("v2.22R.5E6F7A8B");
    const old = (await connectClient()).drafts;
    expect(find(old, 38).options).toHaveLength(2);
    expect(find(old, 35).options).toHaveLength(6);
    iron.build("v2.23");
    const current = (await connectClient()).drafts;
    expect(find(current, 38).options?.map((option) => option.label)).toEqual(["Off", "Default", "Safe"]);
    expect(find(current, 35).options).toHaveLength(7);
    expect(find(current, 2).options?.[5].label).toBe("50 sec");
    expect(find(current, 2).options?.[6].label).toBe("1 min");
  });
});

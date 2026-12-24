import {
  BLE_SETTING_IDS, buildBleSettings, convertTemperature, isTemperatureSetting, SETTING, unitFromValue, validateBleSettingValue,
  type TemperatureUnit
} from "@/lib/ble/settings";
import type { BleSettingDraft, BleSnapshot } from "@/lib/types";

export const BLE_BULK_SERVICE = "9eae1000-9d0d-48c5-aa55-33e27f9bc533";
export const BLE_LIVE_SERVICE = "d85ef000-168e-4a71-aa55-33e27f9bc533";
export const BLE_SETTINGS_SERVICE = "f6d80000-5a10-4eba-aa55-33e27f9bc533";
export const BLE_SAVE_CHARACTERISTIC = "f6d7ffff-5a10-4eba-aa55-33e27f9bc533";

const BULK_CHARACTERISTICS = {
  live: "9eae1001-9d0d-48c5-aa55-33e27f9bc533",
  build: "9eae1003-9d0d-48c5-aa55-33e27f9bc533",
  serial: "9eae1004-9d0d-48c5-aa55-33e27f9bc533",
  uniqueId: "9eae1005-9d0d-48c5-aa55-33e27f9bc533"
} as const;

export function settingCharacteristicUuid(id: number): string {
  if (!Number.isInteger(id) || id < 0 || id > 0xffff) throw new Error("BLE setting id must be a uint16.");
  return `f6d7${id.toString(16).padStart(4, "0")}-5a10-4eba-aa55-33e27f9bc533`;
}

function uint16Bytes(value: number): Uint8Array {
  return new Uint8Array([value & 0xff, (value >>> 8) & 0xff]);
}

function uint16Buffer(value: number): ArrayBuffer {
  const copy = new Uint8Array(2);
  copy.set(uint16Bytes(value));
  return copy.buffer;
}

function readU16(view: DataView): number {
  return view.getUint16(0, true);
}

function decodeText(view: DataView): string {
  return new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)).replace(/\0+$/g, "");
}

export function decodeBinaryIdentifier(view: DataView): string {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join(":");
}

function readTelemetry(view: DataView): Record<string, number> {
  const names = [
    "tipTempC",
    "setPointC",
    "dcInputMv",
    "handleTempC",
    "powerLevel",
    "powerSource",
    "tipResistance",
    "uptimeSeconds",
    "lastMovementSeconds",
    "maxTempC",
    "rawTip",
    "hallSensor",
    "operatingMode",
    "estimatedWatts"
  ];
  const result: Record<string, number> = {};
  for (let index = 0; index < names.length && index * 4 + 4 <= view.byteLength; index += 1) {
    result[names[index]] = view.getUint32(index * 4, true);
  }
  return result;
}

export type AppliedBleSetting = { id: number; value: number };

export class BleWriteError extends Error {
  constructor(message: string, readonly applied: AppliedBleSetting[], readonly uncertainId: number) {
    super(message);
    this.name = "BleWriteError";
  }
}

// Nothing was written: the staged temperatures no longer match the iron.
export class BleUnitChangedError extends Error {
  constructor() {
    super("The temperature unit was changed on the iron. Refresh settings, then check the staged temperatures.");
    this.name = "BleUnitChangedError";
  }
}

export class PinecilBleClient {
  onDisconnect: (source: PinecilBleClient) => void = () => undefined;
  private device?: BluetoothDevice;
  private server?: BluetoothRemoteGATTServer;
  private disconnectListener?: () => void;
  private readOnly = true;
  private queue: Promise<unknown> = Promise.resolve();
  private generation = 0;
  // The boost temperature for each unit while a unit change is unfinished, so a
  // retry never converts an already converted value.
  private boostByUnit?: Record<TemperatureUnit, number>;

  // Snapshot, telemetry and writes share one GATT operation queue. Work queued
  // for an old connection is rejected rather than sent to a replacement iron.
  private enqueue<T>(operation: (server: BluetoothRemoteGATTServer) => Promise<T>): Promise<T> {
    const server = this.server;
    const generation = this.generation;
    const pending = this.queue.then(async () => {
      if (!server || !server.connected || generation !== this.generation) throw new Error("Bluetooth client is not connected.");
      const result = await operation(server);
      if (generation !== this.generation) throw new Error("Bluetooth connection changed during the operation.");
      return result;
    });
    this.queue = pending.catch(() => undefined);
    return pending;
  }

  async connect(): Promise<string> {
    if (!navigator.bluetooth) throw new Error("Web Bluetooth is not available in this browser.");
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [BLE_BULK_SERVICE] }],
      optionalServices: [BLE_BULK_SERVICE, BLE_LIVE_SERVICE, BLE_SETTINGS_SERVICE]
    });
    if (!device.gatt) throw new Error("Selected device does not expose GATT.");
    this.device = device;
    this.disconnectListener = () => {
      this.generation += 1;
      this.readOnly = true;
      this.onDisconnect(this);
    };
    device.addEventListener("gattserverdisconnected", this.disconnectListener);
    this.server = await device.gatt.connect();
    return device.name ?? "Pinecil V2";
  }

  async snapshot(deviceName = "Pinecil V2"): Promise<BleSnapshot> {
    return this.enqueue(async (server) => {
      const bulk = await server.getPrimaryService(BLE_BULK_SERVICE);
      const buildId = await this.readText(bulk, BULK_CHARACTERISTICS.build).catch(() => undefined);
      const serial = await this.readBinaryIdentifier(bulk, BULK_CHARACTERISTICS.serial).catch(() => undefined);
      const uniqueId = await this.readBinaryIdentifier(bulk, BULK_CHARACTERISTICS.uniqueId).catch(() => undefined);
      const telemetry = await this.readBulkTelemetry(bulk).catch(() => ({}));
      const settingsService = await server.getPrimaryService(BLE_SETTINGS_SERVICE).catch(() => undefined);
      const settings = buildBleSettings(await this.readSettingValues(settingsService), buildId);
      const bleMode = settings.find((setting) => setting.id === SETTING.bluetooth)?.value;
      this.readOnly = bleMode !== 1;
      return {
        deviceName, buildId, serial, uniqueId, telemetry,
        readOnly: this.readOnly,
        accessUnknown: bleMode === undefined,
        settings: settings.map((setting) => ({ ...setting, writable: setting.writable && !this.readOnly }))
      };
    });
  }

  private async settingCharacteristic(server: BluetoothRemoteGATTServer, id: number) {
    return (await server.getPrimaryService(BLE_SETTINGS_SERVICE)).getCharacteristic(settingCharacteristicUuid(id));
  }

  private async readValue(server: BluetoothRemoteGATTServer, id: number) {
    return readU16(await (await this.settingCharacteristic(server, id)).readValue());
  }

  private async writeValue(server: BluetoothRemoteGATTServer, id: number, value: number) {
    const characteristic = await this.settingCharacteristic(server, id);
    await characteristic.writeValue(uint16Buffer(value));
    const actual = readU16(await characteristic.readValue());
    if (actual !== value) throw new Error(`The iron reports ${actual}, not ${value}`);
  }

  // IronOS only converts temperatures when the unit is changed in its own menu.
  // Over Bluetooth it would keep the raw numbers, turning 608 °F into 608 °C.
  private async planUnitChange(server: BluetoothRemoteGATTServer, drafts: BleSettingDraft[]) {
    const unitDraft = drafts.find((draft) => draft.id === SETTING.temperatureUnit);
    const touched = drafts.some((draft) => draft.dirty && (isTemperatureSetting(draft.id) || draft.id === SETTING.temperatureUnit));
    if (!touched && !this.boostByUnit) return undefined;
    const from = unitFromValue(await this.readValue(server, SETTING.temperatureUnit));
    const to = unitFromValue(unitDraft?.draftValue);
    if (!from || !to || from !== unitFromValue(unitDraft?.originalValue)) throw new BleUnitChangedError();
    for (const draft of drafts) {
      if (!isTemperatureSetting(draft.id)) continue;
      if (draft.unit !== to || (from !== to && !draft.dirty)) throw new BleUnitChangedError();
    }
    if (from !== to && !this.boostByUnit) {
      const boost = await this.readValue(server, SETTING.boostTemp);
      this.boostByUnit = { [from]: boost, [to]: convertTemperature(SETTING.boostTemp, boost, from, to) } as Record<TemperatureUnit, number>;
    }
    return { from, to };
  }

  // Pass every draft, not only the changed ones, so the batch can be checked
  // against the unit the iron is using right now.
  async writeSettingDrafts(drafts: BleSettingDraft[]): Promise<AppliedBleSetting[]> {
    const staged = drafts.map((draft) => ({ ...draft }));
    const dirty = staged.filter((draft) => draft.dirty);
    for (const draft of dirty) validateBleSettingValue(draft, draft.draftValue);
    return this.enqueue(async (server) => {
      if (this.readOnly) throw new Error("Bluetooth write access has not been confirmed. Refresh settings first.");
      const unit = await this.planUnitChange(server, staged);
      const writes = dirty.map((draft) => ({ id: draft.id, name: draft.name, value: draft.draftValue! }));
      if (unit && this.boostByUnit) writes.push({ id: SETTING.boostTemp, name: "Boost temperature", value: this.boostByUnit[unit.to] });
      if (unit && unit.from !== unit.to) {
        // The same number is always cooler in °F. Switching to °F first, or to °C
        // last, means an interrupted batch can only leave the iron too cool.
        const rank = (id: number) => id === SETTING.temperatureUnit ? 1 : isTemperatureSetting(id) ? (unit.to === "°F" ? 2 : 0) : 3;
        writes.sort((a, b) => rank(a.id) - rank(b.id));
      }
      const applied: AppliedBleSetting[] = [];
      for (const { id, name, value } of writes) {
        try {
          await this.writeValue(server, id, value);
          if (id !== SETTING.boostTemp) applied.push({ id, value });
        } catch (error) {
          throw new BleWriteError(
            `${name}: ${error instanceof Error ? error.message : "Write failed"}. ${applied.length} change(s) confirmed; refresh settings to check the remaining values.`,
            applied, id
          );
        }
      }
      this.boostByUnit = undefined;
      return applied;
    });
  }

  async saveSettings() {
    return this.enqueue(async (server) => {
      if (this.readOnly) throw new Error("Bluetooth write access has not been confirmed.");
      if (this.boostByUnit) {
        const unit = unitFromValue(await this.readValue(server, SETTING.temperatureUnit));
        if (!unit) throw new BleUnitChangedError();
        await this.writeValue(server, SETTING.boostTemp, this.boostByUnit[unit]);
        this.boostByUnit = undefined;
      }
      const service = await server.getPrimaryService(BLE_SETTINGS_SERVICE);
      await (await service.getCharacteristic(BLE_SAVE_CHARACTERISTIC)).writeValue(uint16Buffer(1));
    });
  }

  async readLiveTelemetry(): Promise<Record<string, number>> {
    return this.enqueue(async (server) => this.readBulkTelemetry(await server.getPrimaryService(BLE_BULK_SERVICE)));
  }

  disconnect() {
    this.generation += 1;
    this.readOnly = true;
    this.boostByUnit = undefined;
    if (this.device && this.disconnectListener) {
      (this.device as unknown as EventTarget).removeEventListener("gattserverdisconnected", this.disconnectListener);
    }
    this.server?.disconnect();
    this.server = undefined;
    this.device = undefined;
    this.disconnectListener = undefined;
  }

  private async readText(service: BluetoothRemoteGATTService, uuid: string) {
    return decodeText(await (await service.getCharacteristic(uuid)).readValue());
  }

  private async readBinaryIdentifier(service: BluetoothRemoteGATTService, uuid: string) {
    return decodeBinaryIdentifier(await (await service.getCharacteristic(uuid)).readValue());
  }

  private async readBulkTelemetry(service: BluetoothRemoteGATTService) {
    const view = await (await service.getCharacteristic(BULK_CHARACTERISTICS.live)).readValue();
    if (view.byteLength < 4 || view.byteLength % 4) throw new Error("Bluetooth telemetry response is incomplete.");
    return readTelemetry(view);
  }

  private async readSettingValues(service?: BluetoothRemoteGATTService): Promise<Map<number, number>> {
    const values = new Map<number, number>();
    if (!service) return values;
    for (const id of BLE_SETTING_IDS) {
      try {
        values.set(id, readU16(await (await service.getCharacteristic(settingCharacteristicUuid(id))).readValue()));
      } catch { /* Reported to the user as an unavailable setting. */ }
    }
    return values;
  }
}

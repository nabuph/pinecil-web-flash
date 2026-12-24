import { buildBleSettings } from "@/lib/ble/settings";
import { buildDfuSeFile } from "@/lib/protocol/dfu";
import type { BleSnapshot, PinecilModel } from "@/lib/types";

export function makeMockFirmware(model: PinecilModel, language: string): Uint8Array {
  const payload = new TextEncoder().encode(`Pinecil ${model} ${language} demo firmware image`);
  if (model === "v1") return buildDfuSeFile(payload, 0x08004000);
  const bytes = new Uint8Array(256 * 1024);
  bytes.set(payload, 0);
  return bytes;
}

export function makeMockBleSnapshot(): BleSnapshot {
  return {
    deviceName: "Pinecil V2 Bluetooth demo",
    buildId: "v2.23-demo",
    serial: "PC2V2-BLE-DEMO",
    uniqueId: "70:10:64:00:00:be:ef:02",
    readOnly: false,
    telemetry: {
      tipTempC: 31,
      setPointC: 320,
      handleTempC: 280,
      dcInputMv: 200,
      powerLevel: 0,
      powerSource: 1,
      tipResistance: 62,
      uptimeSeconds: 1280,
      lastMovementSeconds: 80,
      maxTempC: 450,
      rawTip: 1840,
      hallSensor: 0,
      operatingMode: 0,
      estimatedWatts: 420
    },
    settings: buildBleSettings(new Map([[0, 320], [1, 150], [2, 5], [15, 0], [24, 65], [33, 0], [34, 26], [35, 5], [37, 1], [38, 1]]), "v2.23")
  };
}

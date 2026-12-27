import { useRef, useState } from "react";
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useBleSettings } from "@/hooks/use-ble-settings";
import { BleWriteError, type PinecilBleClient } from "@/lib/ble/pinecil-ble";
import { buildBleSettings } from "@/lib/ble/settings";
import type { BleSnapshot, FlashPhase } from "@/lib/types";

it("reconciles confirmed and uncertain writes before allowing persistence", async () => {
  const snapshot: BleSnapshot = { deviceName: "Test iron", readOnly: false, telemetry: {}, settings: buildBleSettings(new Map([[0, 320], [1, 150], [15, 0]])).slice(0, 2) };
  const writeSettingDrafts = vi.fn().mockRejectedValue(new BleWriteError("Readback failed", [{ id: 0, value: 330 }], 1));
  const saveSettings = vi.fn().mockResolvedValue(undefined);
  const refresh = vi.fn().mockResolvedValue({ ...snapshot, settings: snapshot.settings.map((setting) => ({ ...setting, value: setting.id === 0 ? 330 : 160 })) });
  const client = { writeSettingDrafts, saveSettings, snapshot: refresh } as unknown as PinecilBleClient;
  const addLog = vi.fn();
  const { result } = renderHook(() => {
    const [bleSnapshot, setBleSnapshot] = useState<BleSnapshot | undefined>(snapshot);
    const [, setPhase] = useState<FlashPhase>("detect");
    const [, setProgress] = useState(0);
    const bleRef = useRef<PinecilBleClient | undefined>(client);
    return useBleSettings({ bleSnapshot, setBleSnapshot, bleRef, bleDemo: false, blocked: false, addLog, setPhase, setProgress });
  });
  act(() => result.current.resetBleSettings(snapshot));
  act(() => {
    result.current.updateBleDraft(result.current.bleDrafts[0], 330);
    result.current.updateBleDraft(result.current.bleDrafts[1], 160);
  });
  // A failed apply must never go on to save.
  await act(async () => result.current.applyBleDrafts(true));
  expect(saveSettings).not.toHaveBeenCalled();
  expect(result.current.bleDrafts[0]).toMatchObject({ value: 330, originalValue: 330, dirty: false });
  expect(result.current.bleDrafts[1]).toMatchObject({ value: undefined, draftValue: 160, writable: false, dirty: true });
  expect(result.current.bleUnsaved).toBe(true);
  expect(result.current.bleNeedsRefresh).toBe(true);
  await act(async () => result.current.saveBle());
  expect(saveSettings).not.toHaveBeenCalled();
  await act(async () => result.current.refreshBleSettings());
  expect(result.current.bleNeedsRefresh).toBe(false);
  expect(result.current.bleDrafts.every((setting) => !setting.dirty)).toBe(true);
  expect(result.current.bleUnsaved).toBe(true);
  await act(async () => result.current.saveBle());
  expect(saveSettings).toHaveBeenCalledOnce();
  expect(result.current.bleUnsaved).toBe(false);
});

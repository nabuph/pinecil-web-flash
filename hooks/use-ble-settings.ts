"use client";

import { useCallback, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { BleUnitChangedError, BleWriteError, PinecilBleClient, type AppliedBleSetting } from "@/lib/ble/pinecil-ble";
import { makeBleDrafts, rebaseBleDrafts, stageBleDraft, validateBleSettingValue } from "@/lib/ble/settings";
import type { BleSettingDraft, BleSnapshot, FlashPhase } from "@/lib/types";
import type { LogLine } from "@/components/activity-log";

export function useBleSettings({ bleSnapshot, setBleSnapshot, bleRef, bleDemo, blocked, addLog, setPhase, setProgress }: {
  bleSnapshot?: BleSnapshot;
  setBleSnapshot: Dispatch<SetStateAction<BleSnapshot | undefined>>;
  bleRef: RefObject<PinecilBleClient | undefined>;
  bleDemo: boolean;
  blocked: boolean;
  addLog: (level: LogLine["level"], message: string) => void;
  setPhase: Dispatch<SetStateAction<FlashPhase>>;
  setProgress: Dispatch<SetStateAction<number>>;
}) {
  const revision = useRef(0);
  const [status, setStatus] = useState<"idle" | "applying" | "refreshing" | "saving">("idle");
  const busy = blocked || status !== "idle";
  const [bleUnsaved, setBleUnsaved] = useState(false);
  const [bleNeedsRefresh, setBleNeedsRefresh] = useState(false);
  const [bleSettingsError, setBleSettingsError] = useState<string>();
  const [bleDrafts, setBleDrafts] = useState<BleSettingDraft[]>([]);
  const resetBleSettings = useCallback((snapshot?: BleSnapshot) => {
    revision.current += 1;
    setBleDrafts(snapshot ? makeBleDrafts(snapshot.settings) : []);
    setBleUnsaved(false);
    setBleNeedsRefresh(false);
    setBleSettingsError(undefined);
    setStatus("idle");
  }, []);
  const updateBleDraft = useCallback((setting: BleSettingDraft, value: number) => {
    setBleDrafts((drafts) => stageBleDraft(drafts, setting.id, value));
  }, []);

  const reconcileBleWrites = useCallback((applied: AppliedBleSetting[], uncertainId?: number) => {
    const values = new Map(applied.map((setting) => [setting.id, setting.value]));
    setBleDrafts((drafts) => drafts.map((draft) => {
      if (draft.id === uncertainId) return { ...draft, value: undefined, writable: false, readError: "Write outcome unknown. Refresh settings before continuing." };
      const value = values.get(draft.id);
      return value === undefined ? draft : { ...draft, value, originalValue: value, dirty: draft.draftValue !== value };
    }));
    setBleSnapshot((snapshot) => snapshot ? {
      ...snapshot, settings: snapshot.settings.map((setting) => {
        if (setting.id === uncertainId) return { ...setting, value: undefined, writable: false, readError: "Write outcome unknown." };
        return values.has(setting.id) ? { ...setting, value: values.get(setting.id) } : setting;
      })
    } : snapshot);
    if (applied.length || uncertainId !== undefined) setBleUnsaved(true);
    if (uncertainId !== undefined) setBleNeedsRefresh(true);
  }, [setBleSnapshot]);

  const persist = useCallback(async (client: PinecilBleClient | undefined) => {
    setStatus("saving");
    setPhase("flash");
    setProgress(35);
    if (!bleDemo) {
      if (!client) throw new Error("Connect over Bluetooth before saving settings.");
      await client.saveSettings();
      if (bleRef.current !== client) return;
    }
    setBleUnsaved(false);
    setPhase("done");
    setProgress(100);
    addLog("OK", "Bluetooth settings saved to device flash.");
  }, [addLog, bleDemo, bleRef, setPhase, setProgress]);

  const applyBleDrafts = useCallback(async (thenSave = false) => {
    if (busy || bleNeedsRefresh) return;
    const dirty = bleDrafts.filter((draft) => draft.dirty);
    if (!dirty.length) return;
    const client = bleRef.current;
    const run = revision.current;
    setStatus("applying");
    setBleSettingsError(undefined);
    setPhase("flash");
    setProgress(0);
    try {
      for (const draft of dirty) validateBleSettingValue(draft, draft.draftValue);
      if (!bleDemo && !client) throw new Error("Connect over Bluetooth before applying settings.");
      const applied = bleDemo
        ? dirty.map((draft) => ({ id: draft.id, value: draft.draftValue! }))
        : await client!.writeSettingDrafts(bleDrafts);
      if (!bleDemo && bleRef.current !== client) return;
      reconcileBleWrites(applied);
      addLog("OK", `Applied ${applied.length} Bluetooth setting change(s).${thenSave ? "" : " Save to flash to keep them after reboot."}`);
      if (thenSave) {
        await persist(client);
        return;
      }
      setPhase("done");
      setProgress(100);
    } catch (error) {
      if (!bleDemo && bleRef.current !== client) return;
      if (error instanceof BleWriteError) reconcileBleWrites(error.applied, error.uncertainId);
      if (error instanceof BleUnitChangedError) setBleNeedsRefresh(true);
      const message = error instanceof Error ? error.message : "Bluetooth setting write failed.";
      setBleSettingsError(message);
      setPhase("fail");
      addLog("ERROR", message);
    } finally {
      if (run === revision.current) setStatus("idle");
    }
  }, [addLog, bleDemo, bleDrafts, bleNeedsRefresh, bleRef, busy, persist, reconcileBleWrites, setPhase, setProgress]);

  const deviceName = bleSnapshot?.deviceName;
  const refreshBleSettings = useCallback(async () => {
    const client = bleRef.current;
    const run = revision.current;
    if (busy || !client || bleDemo) return;
    setStatus("refreshing");
    setBleSettingsError(undefined);
    try {
      const snapshot = await client.snapshot(deviceName);
      if (bleRef.current !== client) return;
      setBleSnapshot(snapshot);
      setBleDrafts((drafts) => rebaseBleDrafts(snapshot.settings, drafts));
      setBleNeedsRefresh(snapshot.accessUnknown === true || snapshot.settings.some((setting) => Boolean(setting.readError)));
      addLog("INFO", "Bluetooth settings refreshed. Staged edits have been preserved.");
    } catch (error) {
      if (bleRef.current !== client) return;
      setBleSettingsError(error instanceof Error ? error.message : "Settings refresh failed.");
    } finally {
      if (run === revision.current) setStatus("idle");
    }
  }, [addLog, bleDemo, bleRef, busy, deviceName, setBleSnapshot]);

  const saveBle = useCallback(async () => {
    if (busy || !bleUnsaved || bleNeedsRefresh || bleDrafts.some((draft) => draft.dirty)) return;
    const client = bleRef.current;
    const run = revision.current;
    setBleSettingsError(undefined);
    try {
      await persist(client);
    } catch (error) {
      if (!bleDemo && bleRef.current !== client) return;
      const message = error instanceof Error ? error.message : "Unable to save Bluetooth settings.";
      setBleSettingsError(message);
      setPhase("fail");
      addLog("ERROR", message);
    } finally {
      if (run === revision.current) setStatus("idle");
    }
  }, [addLog, bleDemo, bleDrafts, bleNeedsRefresh, bleRef, bleUnsaved, busy, persist, setPhase]);

  return { bleDrafts, bleUnsaved, bleNeedsRefresh, bleSettingsError, resetBleSettings,
    updateBleDraft, applyBleDrafts, refreshBleSettings, saveBle, pending: status !== "idle" };
}

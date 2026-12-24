"use client";

import { useCallback, useEffect, useState } from "react";
import type { PinecilBleClient } from "@/lib/ble/pinecil-ble";
import type { LogLine } from "@/components/activity-log";

export type BleTelemetrySample = { at: number; telemetry: Record<string, number> };

function demoTelemetry(seconds: number): Record<string, number> {
  return {
    tipTempC: Math.round(190 + Math.sin(seconds / 2.7) * 46), setPointC: 320,
    handleTempC: Math.round(300 + Math.sin(seconds / 5.5) * 30), dcInputMv: Math.round(199 + Math.sin(seconds / 3.1) * 3),
    powerLevel: Math.max(0, Math.round(54 + Math.sin(seconds / 1.6) * 30)), powerSource: 1, tipResistance: 62,
    uptimeSeconds: Math.round((seconds + 120) * 10), lastMovementSeconds: Math.round((seconds % 18) * 10 + 10),
    maxTempC: 450, rawTip: Math.round(1840 + Math.sin(seconds / 1.9) * 180),
    hallSensor: Math.max(0, Math.round(6 + Math.sin(seconds / 2.2) * 6)), operatingMode: seconds % 24 > 18 ? 1 : 0,
    estimatedWatts: Math.max(0, Math.round(340 + Math.sin(seconds / 1.6) * 190))
  };
}

export function useBleTelemetry(client: PinecilBleClient | undefined, demo: boolean, connected: boolean,
  onTelemetry: (telemetry: Record<string, number>) => void, addLog: (level: LogLine["level"], message: string) => void, initial: Record<string, number> = {}) {
  const [history, setHistory] = useState<BleTelemetrySample[]>(() => Object.keys(initial).length ? [{ at: Date.now(), telemetry: initial }] : []);
  const [lastUpdated, setLastUpdated] = useState<number | undefined>(() => history[0]?.at);
  const [retrying, setRetrying] = useState(false);
  const [now, setNow] = useState(Date.now);
  const record = useCallback((telemetry: Record<string, number>, at = Date.now()) => {
    if (!Object.keys(telemetry).length) return;
    setHistory((history) => [...history, { at, telemetry: { ...telemetry } }].slice(-90));
    setLastUpdated(at);
    setNow(at);
  }, []);
  useEffect(() => {
    if (!connected) return;
    let alive = true;
    let failures = 0;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const clock = setInterval(() => setNow(Date.now()), 1000);
    const poll = async () => {
      if (!alive) return;
      try {
        if (!demo && !client) return;
        const telemetry = demo ? demoTelemetry((Date.now() - started) / 1000) : await client!.readLiveTelemetry();
        if (!alive) return;
        if (failures) addLog("OK", "Bluetooth telemetry resumed.");
        failures = 0;
        setRetrying(false);
        onTelemetry(telemetry);
        record(telemetry);
      } catch (error) {
        if (!alive) return;
        failures += 1;
        setRetrying(true);
        if (failures === 1) addLog("WARN", `Bluetooth telemetry paused; retrying. ${error instanceof Error ? error.message : "Read failed."}`);
      } finally {
        if (alive) {
          timer = setTimeout(poll, Math.min(10000, 1000 * 2 ** failures));
        }
      }
    };
    timer = setTimeout(poll, 1000);
    return () => { alive = false; clearTimeout(timer); clearInterval(clock); };
  }, [addLog, client, connected, demo, onTelemetry, record]);

  const ageSeconds = lastUpdated === undefined ? undefined : Math.max(0, Math.floor((now - lastUpdated) / 1000));
  return { history, lastUpdated, ageSeconds, stale: retrying || (ageSeconds !== undefined && ageSeconds > 5), retrying };
}

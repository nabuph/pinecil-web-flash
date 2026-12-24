"use client";

import { useState, type ComponentProps } from "react";
import { BlePanel, BleSettingsPanel } from "@/components/ble-panel";
import type { LogLine } from "@/components/activity-log";
import { useBleTelemetry } from "@/hooks/use-ble-telemetry";
import type { PinecilBleClient } from "@/lib/ble/pinecil-ble";
import type { BleSnapshot } from "@/lib/types";

// Owns the live readings for one connection. Keeping them here means the
// once-a-second updates redraw this panel and not the whole app.
export function BleWorkspace({ addLog, client, demo, settings, snapshot, view }: {
  addLog(level: LogLine["level"], message: string): void;
  client?: PinecilBleClient;
  demo: boolean;
  settings: Omit<ComponentProps<typeof BleSettingsPanel>, "snapshot">;
  snapshot: BleSnapshot;
  view: "ble" | "ble-settings";
}) {
  const [telemetry, setTelemetry] = useState(snapshot.telemetry);
  const { history, ...status } = useBleTelemetry(client, demo, true, setTelemetry, addLog, snapshot.telemetry);

  return (
    <div className="fade-in" key={view}>
      {view === "ble"
        ? <BlePanel snapshot={{ ...snapshot, telemetry }} telemetryHistory={history} telemetryStatus={status} />
        : <BleSettingsPanel {...settings} snapshot={snapshot} />}
    </div>
  );
}

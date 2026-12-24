"use client";

import { Bluetooth, Loader2, Play, Usb } from "lucide-react";

// Demo (mock device) controls are hidden on production builds when
// NEXT_PUBLIC_DISABLE_DEMO is set. Local dev and `npm run build` keep them.
const SHOW_DEMO = process.env.NEXT_PUBLIC_DISABLE_DEMO !== "true";

export function WorkspaceSplash({
  busy,
  bluetoothConnectDisabled,
  usbConnectDisabled,
  message,
  onConnectBluetoothDemo,
  onConnectBluetooth,
  onConnectPinecil,
  onConnectDemo,
  showBluetoothActions,
  showConnectAction,
  showUsbActions,
  title
}: {
  busy: boolean;
  bluetoothConnectDisabled: boolean;
  usbConnectDisabled: boolean;
  message: string;
  onConnectBluetoothDemo(): void;
  onConnectBluetooth(): void;
  onConnectPinecil(): void;
  onConnectDemo(): void;
  showBluetoothActions: boolean;
  showConnectAction: boolean;
  showUsbActions: boolean;
  title: string;
}) {
  return (
    <div className="panel-section">
      <div className="section-heading">
        <div className="section-heading-text">
          <h2>{title}</h2>
          <p>{message}</p>
        </div>
      </div>
      <div className="device-splash-guides">
        {showUsbActions ? (
          <section className="device-splash-guide splash-card">
            <div className="device-splash-guide-body splash-card-body">
              <h3>USB flashing</h3>
              <p>
                Use only the USB-C port, not the DC barrel jack. Hold [-] before plugging USB-C into the Pinecil,
                keep holding for 10-15 seconds, then release. A black screen means flash mode is ready for
                firmware or boot logo updates.
              </p>
              <div className="device-splash-guide-actions">
                {showConnectAction ? (
                  <button className="btn btn-primary" disabled={usbConnectDisabled} onClick={onConnectPinecil} type="button">
                    {busy ? <Loader2 className="spin" size={14} /> : <Usb size={14} />}
                    Connect USB
                  </button>
                ) : null}
                {SHOW_DEMO ? (
                  <button className="btn btn-icon" aria-label="USB demo" disabled={busy} onClick={onConnectDemo} type="button">
                    <Play size={14} />
                  </button>
                ) : null}
              </div>
            </div>
          </section>
        ) : null}
        {showBluetoothActions ? (
          <section className="device-splash-guide splash-card">
            <div className="device-splash-guide-body splash-card-body">
              <h3>Bluetooth telemetry and settings</h3>
              <p>
                Bluetooth needs a Pinecil V2 on IronOS 2.21 or newer, powered normally instead of flash mode.
                On the iron, open Settings, find Bluetooth, and set it to + for full access. R is read-only, so
                telemetry works but setting writes are blocked.
              </p>
              <div className="device-splash-guide-actions">
                <button className="btn btn-primary" disabled={bluetoothConnectDisabled} onClick={onConnectBluetooth} type="button">
                  {busy ? <Loader2 className="spin" size={14} /> : <Bluetooth size={14} />}
                  Connect Bluetooth
                </button>
                {SHOW_DEMO ? (
                  <button className="btn btn-icon" aria-label="Bluetooth demo" disabled={busy} onClick={onConnectBluetoothDemo} type="button">
                    <Play size={14} />
                  </button>
                ) : null}
              </div>
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}

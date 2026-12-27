"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { firmwareFileName } from "@/lib/catalog/releases";
import { useBleSettings } from "@/hooks/use-ble-settings";
import { useHardwareSession } from "@/hooks/use-hardware-session";
import { useReleaseCatalog } from "@/hooks/use-release-catalog";
import { downloadAssetBytes } from "@/lib/firmware/download";
import { PinecilBleClient } from "@/lib/ble/pinecil-ble";
import { makeMockBleSnapshot, makeMockFirmware } from "@/lib/demo";
import { prepareInstall, flashPrepared, verifyExpectedSha256 } from "@/lib/flash/pipeline";
import { useBrowserSupport } from "@/hooks/use-browser-support";
import { useFlashGuard } from "@/hooks/use-flash-guard";
import { useTheme } from "@/hooks/use-theme";
import { useLogoStudio } from "@/hooks/use-logo-studio";
import { WebSerialBlispFlasher } from "@/lib/protocol/blisp";
import { parseDfuSuffix, WebUsbDfuFlasher } from "@/lib/protocol/dfu";
import type {
  BleSnapshot,
  FlashPhase,
  FlashProgress,
  FlashTarget,
} from "@/lib/types";
import { formatBytes, nowStamp } from "@/lib/utils/hash";
import { AlertTriangle, Loader2, RefreshCw, Unplug } from "lucide-react";
import { ProjectFooter, Sidebar, type Mode, type ModeAvailability } from "@/components/sidebar";
import { ActivityLog, type ActivityFailure, type LogLine } from "@/components/activity-log";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FirmwarePanel } from "@/components/firmware-panel";
import { FlashResultPanel, type FlashOutcome } from "@/components/flash-result";
import { LogoStudio } from "@/components/logo-studio";
import { BleWorkspace } from "@/components/ble-workspace";
import { WorkspaceSplash } from "@/components/workspace-splash";

const initialLogs: LogLine[] = [
  { time: "--:--:--", level: "INFO", message: "Pinecil Web Flash loaded." },
  { time: "--:--:--", level: "WARN", message: "Use a Chromium desktop browser for WebUSB, Web Serial, and Web Bluetooth." }
];

const unconfirmed = [false, false, false];

// requestPort()/requestDevice() reject with NotFoundError or AbortError when
// the user dismisses the picker without choosing anything. Treat those as
// "user changed their mind" rather than a real error so we don't spam the
// activity log.
function isUserCancellation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const name = (err as { name?: unknown }).name;
  return name === "NotFoundError" || name === "AbortError";
}

function usbChooserClosedMessage() {
  return "Chrome closed the USB device chooser without selecting a device. If no dialog appeared, check Chrome serial permissions, OS USB accessory prompts, and the USB cable or port, then try again.";
}

// Why each page cannot be used with the current connection; undefined means it can.
function modeAvailabilityFor(connection: "usb" | "bluetooth" | undefined, v1: boolean): ModeAvailability {
  const usbReason = (work: string, connect: string) => connection === "usb" ? undefined
    : connection === "bluetooth" ? `Disconnect Bluetooth before using USB ${work}.` : `Connect over USB to ${connect}.`;
  const bluetoothReason = (work: string, connect: string) => connection === "bluetooth" ? undefined
    : connection === "usb" ? `Disconnect USB before using Bluetooth ${work}.` : `Connect over Bluetooth to ${connect}.`;
  return {
    firmware: usbReason("firmware flashing", "flash firmware"),
    logo: usbReason("boot-logo flashing", "flash a boot logo"),
    ble: v1 ? "Telemetry requires a Pinecil V2 Bluetooth connection." : bluetoothReason("telemetry", "view telemetry"),
    "ble-settings": v1 ? "Settings over Bluetooth require Pinecil V2." : bluetoothReason("settings", "edit settings")
  };
}

export function AppShell() {
  const [theme, setTheme] = useTheme();
  const [mode, setMode] = useState<Mode>();
  const [target, setTarget] = useState<FlashTarget>();
  const [phase, setPhase] = useState<FlashPhase>("connect");
  const [progress, setProgress] = useState(0);
  const [logs, setLogs] = useState<LogLine[]>(initialLogs);
  const [activityOpen, setActivityOpen] = useState(false);
  const [usbBusy, setBusy] = useState(false);
  const [flashing, setFlashing] = useState(false);
  const [versionReadBusy, setVersionReadBusy] = useState(false);
  const [versionInfoRead, setVersionInfoRead] = useState(false);
  const [confirmations, setConfirmations] = useState(unconfirmed);
  const [flashOutcome, setFlashOutcome] = useState<FlashOutcome>();
  const [failure, setFailure] = useState<Pick<ActivityFailure, "label" | "detail"> & { retry?: "firmware" | "bootLogo" }>();
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const [prereleaseConfirmedFor, setPrereleaseConfirmedFor] = useState<string>();
  const [bleSnapshot, setBleSnapshot] = useState<BleSnapshot>();
  const [bleClient, setBleClient] = useState<PinecilBleClient>();
  const [bleSessionId, setBleSessionId] = useState(0);
  const [bleDemo, setBleDemo] = useState(false);
  const { capable: browserCapable, ...browserSupport } = useBrowserSupport();

  const skipNextSelectionResetRef = useRef(false);
  // True while the activity bar shows a running or failed flash, so that losing
  // the cable does not wipe the reason.
  const keepFlashStatusRef = useRef(false);

  const addLog = useCallback((level: LogLine["level"], message: string) => {
    setLogs((current) => [...current, { time: nowStamp(), level, message }].slice(-90));
  }, []);

  const fail = useCallback((message: string, details?: typeof failure) => {
    setFailure(details);
    setPhase("fail");
    setProgress(100);
    addLog("ERROR", message);
  }, [addLog]);

  const { backendRef, bleRef, preserveDoneOnDisconnectRef, disconnectListenerRef, attachBackend } = useHardwareSession(addLog);

  const { bleDrafts, bleUnsaved, bleNeedsRefresh, bleSettingsError, resetBleSettings,
    updateBleDraft, applyBleDrafts, refreshBleSettings, saveBle, pending: bleSettingsBusy } =
    useBleSettings({ bleSnapshot, setBleSnapshot, bleRef, bleDemo, blocked: usbBusy, addLog, setPhase, setProgress });
  const busy = usbBusy || bleSettingsBusy;
  useFlashGuard(flashing);

  const { reset: resetLogo, generatedLogo, logoDfuFile, logoBusy, logoThreshold, logoInvert, logoPan,
    setLogoThreshold, setLogoInvert, setLogoPan, onLogoImageFile, onLogoDfuFile, restoreDefaultLogo,
    canEditImage, error: logoError } = useLogoStudio(target, addLog);

  // Gate fade-in transitions so they only apply to elements inserted after
  // the initial paint. CSS @starting-style fires when an element is added
  // to the DOM; scoping it under .fades-ready means the very first render
  // doesn't fade. After mount, any future key-driven remount fades in.
  useEffect(() => {
    document.body.classList.add("fades-ready");
  }, []);

  const activeModel = target?.model;

  const { releaseChannel, setReleaseChannel, selectedRelease, selectedReleaseTag, setSelectedReleaseTag,
    channelReleases, firmwareFile, language, setLanguage, languages, unavailableReason: firmwareUnavailable } =
    useReleaseCatalog(activeModel, target?.transport === "demo", addLog);
  const safetyReady = confirmations.every(Boolean);
  // A confirmation counts only for the release and connection it was given for.
  const prereleaseKey = [releaseChannel, selectedReleaseTag, target?.connectedAt].join("|");
  const prereleaseConfirmed = prereleaseConfirmedFor === prereleaseKey;
  const flashReady = Boolean(target && selectedRelease && !firmwareUnavailable && safetyReady &&
    (selectedRelease.channel === "stable" || prereleaseConfirmed));

  // Reset prepared state when selection changes
  useEffect(() => {
    if (skipNextSelectionResetRef.current) {
      skipNextSelectionResetRef.current = false;
      return;
    }
    const bluetoothActive = Boolean(bleRef.current) || bleDemo;
    keepFlashStatusRef.current = false;
    // Handlers also set the phase as they change the selection; this has the last word.
    setProgress(0);
    setPhase(target ? "select" : bluetoothActive ? "detect" : "connect");
    // Only a new connection counts: reading a version also replaces `target`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bleDemo, bleRef, language, mode, selectedReleaseTag, target?.connectedAt]);

  const clearBluetoothState = useCallback(() => {
    try { bleRef.current?.disconnect(); } catch (err) {
      addLog("WARN", err instanceof Error ? err.message : "Unable to close Bluetooth cleanly.");
    }
    bleRef.current = undefined;
    setBleClient(undefined);
    setBleSnapshot(undefined);
    setBleDemo(false);
    setConfirmingDisconnect(false);
    resetBleSettings();
  }, [addLog, bleRef, resetBleSettings]);

  const clearUsbState = useCallback(() => {
    const backend = backendRef.current;
    backendRef.current = undefined;
    if (backend) {
      void backend.close().catch((err) => {
        addLog("WARN", err instanceof Error ? err.message : "Unable to close hardware backend cleanly.");
      });
    }
    setVersionInfoRead(false);
    setTarget(undefined);
    // The checks describe one physical connection.
    setConfirmations(unconfirmed);
    resetLogo();
  }, [addLog, backendRef, resetLogo]);

  const setProgressFromEvent = useCallback(
    (event: FlashProgress) => {
      const next = event.total ? Math.round((event.current / event.total) * 100) : 0;
      const showTraceLog = process.env.NODE_ENV !== "production";
      setPhase(event.phase);
      setProgress(next);
      if (event.log !== false && (!event.trace || showTraceLog)) {
        addLog(
          event.level === "error" ? "ERROR"
            : event.level === "warn" ? "WARN"
            : event.level === "success" ? "OK"
            : "INFO",
          event.message
        );
      }
    },
    [addLog]
  );

  const connectDemo = useCallback(() => {
    setFlashOutcome(undefined);
    clearUsbState();
    clearBluetoothState();
    const demoTarget: FlashTarget = {
      model: "v2",
      transport: "demo",
      label: "Pinecil V2 demo target",
      portName: "Web Serial demo",
      bootloader: "BL70x",
      serial: "PC2V2-DEMO",
      connectedAt: new Date().toISOString()
    };
    setTarget(demoTarget);
    setMode("firmware");
    setPhase("detect");
    addLog("OK", `${demoTarget.label} connected via USB.`);
  }, [addLog, clearBluetoothState, clearUsbState]);

  const connectUsb = useCallback(async () => {
    if (!navigator.serial && !navigator.usb) throw new Error("This browser does not expose WebUSB or Web Serial.");
    let chooserClosed = false;

    // Prompt order matters. Pinecil V2 (BL70x bootloader) shows up as a USB CDC
    // serial port and only Web Serial BLISP can talk to it. Pinecil V1 in DFU
    // mode shows up as a raw USB DFU device. Most Pinecils sold today are V2,
    // so we try Web Serial first to avoid an empty WebUSB DFU picker that the
    // user has to dismiss before getting to the right one. If they cancel the
    // Web Serial picker we fall back to WebUSB DFU for V1 owners.
    const finishConnect = (detected: FlashTarget) => {
      clearBluetoothState();
      setTarget(detected);
      setMode("firmware");
      setPhase("detect");
      addLog("OK", `${detected.label} connected via USB.`);
      return detected;
    };

    if (navigator.serial) {
      const blisp = new WebSerialBlispFlasher();
      attachBackend(blisp);
      try {
        return finishConnect(await blisp.connect());
      } catch (err) {
        await blisp.close().catch(() => undefined);
        backendRef.current = undefined;
        if (isUserCancellation(err)) chooserClosed = true;
        else throw err;
      }
    }

    if (navigator.usb) {
      const dfu = new WebUsbDfuFlasher();
      attachBackend(dfu);
      try {
        return finishConnect(await dfu.connect());
      } catch (err) {
        await dfu.close().catch(() => undefined);
        backendRef.current = undefined;
        if (isUserCancellation(err)) chooserClosed = true;
        else throw err;
      }
    }

    if (chooserClosed) addLog("ERROR", usbChooserClosedMessage());
    return undefined;
  }, [addLog, attachBackend, backendRef, clearBluetoothState]);

  const disconnectTarget = useCallback(async () => {
    setFlashOutcome(undefined);
    clearUsbState();
    clearBluetoothState();
    setMode(undefined);
    setPhase("connect");
    setProgress(0);
    addLog("INFO", "Device disconnected from the app.");
  }, [addLog, clearBluetoothState, clearUsbState]);

  // Keep the ref pointed at the current disconnectTarget for the session
  // SerialPort 'disconnect' event handler to invoke on physical unplug.
  useLayoutEffect(() => {
    disconnectListenerRef.current = () => {
      if (preserveDoneOnDisconnectRef.current) {
        preserveDoneOnDisconnectRef.current = false;
        skipNextSelectionResetRef.current = true;
        clearUsbState();
        addLog("INFO", "Device reset after flashing.");
        return;
      }
      if (keepFlashStatusRef.current) {
        keepFlashStatusRef.current = false;
        skipNextSelectionResetRef.current = true;
        clearUsbState();
        return;
      }
      void disconnectTarget();
    };
  }, [addLog, clearUsbState, disconnectListenerRef, disconnectTarget, preserveDoneOnDisconnectRef]);

  const prepareFirmwareForTarget = useCallback(async () => {
    if (!target || !activeModel) throw new Error("Connect a Pinecil before flashing firmware.");
    if (!selectedRelease) throw new Error("No firmware asset is available for the detected model.");
    if (target.transport === "demo") {
      const bytes = makeMockFirmware(activeModel, language);
      return prepareInstall(target, { kind: "firmware", fileName: firmwareFileName(activeModel, language), bytes, releaseTag: selectedRelease.tag, language });
    }
    if (!firmwareFile) throw new Error("This firmware release has no downloadable files on this copy of the app.");
    const bytes = await downloadAssetBytes(firmwareFile.url);
    await verifyExpectedSha256(bytes, firmwareFile.sha256, "Firmware file");
    return prepareInstall(target, { kind: "firmware", fileName: firmwareFileName(activeModel, language), bytes, releaseTag: selectedRelease.tag, language });
  }, [activeModel, firmwareFile, language, selectedRelease, target]);

  const prepareLogoForTarget = useCallback(async () => {
    if (!target) throw new Error("Connect a Pinecil before flashing a logo.");
    if (generatedLogo) {
      return prepareInstall(target, { kind: "bootLogo", fileName: generatedLogo.fileName, bytes: generatedLogo.bytes });
    }
    if (!logoDfuFile) throw new Error("Choose or generate a boot-logo .dfu file before flashing.");
    const bytes = new Uint8Array(await logoDfuFile.arrayBuffer());
    const suffix = parseDfuSuffix(bytes);
    if (!suffix.crcValid) throw new Error("DFU suffix CRC does not match.");
    return prepareInstall(target, { kind: "bootLogo", fileName: logoDfuFile.name, bytes });
  }, [generatedLogo, logoDfuFile, target]);

  const runFlash = useCallback(async (kind: "firmware" | "bootLogo") => {
    if (busy || (kind === "bootLogo" && logoBusy)) return;
    if (!target) { addLog("WARN", "Connect a Pinecil before flashing."); return; }
    if (kind === "firmware" && !flashReady) { addLog("WARN", firmwareUnavailable ?? "Select firmware and complete its confirmations."); return; }
    if (!safetyReady) { addLog("WARN", "Complete the safety confirmations before flashing."); return; }
    if (kind === "firmware" && selectedRelease?.channel === "prerelease" && !prereleaseConfirmed) {
      addLog("WARN", "Confirm prerelease firmware before flashing."); return;
    }
    // A previous successful reset may still have a short disconnect grace
    // window. A new operation must never inherit it.
    preserveDoneOnDisconnectRef.current = false;
    keepFlashStatusRef.current = true;
    setFailure(undefined);
    setFlashOutcome(undefined);
    setBusy(true);
    setFlashing(true);
    const backend = backendRef.current;
    try {
      setPhase("validate");
      setProgress(0);
      const prepared = kind === "firmware" ? await prepareFirmwareForTarget() : await prepareLogoForTarget();
      addLog("OK", `${prepared.fileName} validated (${formatBytes(prepared.bytes.length)}, SHA-256 ${prepared.sha256?.slice(0, 16)}...).`);
      if (backendRef.current !== backend) throw new Error("Device disconnected while preparing the flash.");
      const result = await flashPrepared(target, backend, prepared, setProgressFromEvent);
      if (!result.ok) throw new Error(result.message);
      if (result.installedFirmwareVersion) {
        setTarget((current) => (
          current
            ? { ...current, installedFirmwareVersion: result.installedFirmwareVersion }
            : current
        ));
      }
      keepFlashStatusRef.current = false;
      setPhase("done");
      setProgress(100);
      setFlashOutcome(kind === "firmware"
        ? { title: "Firmware installed", detail: `IronOS ${result.installedFirmwareVersion ?? prepared.releaseTag} (${prepared.language}) was written to your Pinecil.` }
        : generatedLogo?.isErase
          ? { title: "Default boot logo restored", detail: "The custom boot logo was removed from your Pinecil." }
          : { title: "Boot logo installed", detail: `${prepared.fileName} was written to your Pinecil.` });
      addLog("OK", result.message);
      window.setTimeout(() => {
        preserveDoneOnDisconnectRef.current = false;
      }, 5000);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Flash failed.";
      preserveDoneOnDisconnectRef.current = false;
      fail(message, { label: "Flash failed", detail: message, retry: kind });
    } finally {
      setFlashing(false);
      setBusy(false);
    }
  }, [addLog, backendRef, busy, fail, generatedLogo, logoBusy, flashReady, firmwareUnavailable, prepareFirmwareForTarget, prepareLogoForTarget, prereleaseConfirmed, preserveDoneOnDisconnectRef, safetyReady, selectedRelease?.channel, setProgressFromEvent, target]);

  const downloadLogo = useCallback(() => {
    if (!generatedLogo) return;
    const url = URL.createObjectURL(new Blob([generatedLogo.bytes.buffer as ArrayBuffer], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = generatedLogo.fileName;
    a.click();
    URL.revokeObjectURL(url);
    addLog("INFO", `Prepared download for ${generatedLogo.fileName}.`);
  }, [addLog, generatedLogo]);

  const connectBluetooth = useCallback(async () => {
    const client = new PinecilBleClient();
    client.onDisconnect = (source) => {
      if (bleRef.current !== source) return;
      addLog("WARN", "Bluetooth device disconnected.");
      clearBluetoothState();
      setMode(undefined);
      setPhase("connect");
      setProgress(0);
    };
    let name: string | undefined;
    try {
      name = await client.connect();
      const snapshot = await client.snapshot(name);
      clearUsbState();
      bleRef.current = client;
      setBleClient(client);
      setBleSessionId((id) => id + 1);
      setBleSnapshot(snapshot);
      resetBleSettings(snapshot);
      setBleDemo(false);
      setMode("ble");
      setPhase("detect");
      setProgress(0);
      addLog("OK", `Connected to ${name} via Bluetooth.`);
      if (snapshot.readOnly) addLog("WARN", "Bluetooth reports read-only mode; settings writes are disabled.");
      return snapshot;
    } catch (err) {
      client.disconnect();
      throw err;
    }
  }, [addLog, bleRef, clearBluetoothState, clearUsbState, resetBleSettings]);

  const connectUsbOnly = useCallback(async () => {
    setBusy(true);
    setFailure(undefined);
    setPhase("connect");
    setProgress(0);
    try {
      await connectUsb();
    } catch (err) {
      if (!isUserCancellation(err)) {
        fail(err instanceof Error ? err.message : "USB connection failed.", { label: "Connection failed" });
      }
    } finally {
      setBusy(false);
    }
  }, [connectUsb, fail]);

  const connectBluetoothOnly = useCallback(async () => {
    setBusy(true);
    setFailure(undefined);
    setPhase("connect");
    setProgress(0);
    try {
      await connectBluetooth();
    } catch (err) {
      bleRef.current = undefined;
      setBleSnapshot(undefined);
      if (isUserCancellation(err)) {
        setPhase(target ? "select" : "connect");
      } else {
        fail(err instanceof Error ? err.message : "Bluetooth connection failed.", { label: "Connection failed" });
      }
    } finally {
      setBusy(false);
    }
  }, [bleRef, connectBluetooth, fail, target]);

  const connectPinecil = useCallback(async () => {
    await connectUsbOnly();
  }, [connectUsbOnly]);

  const readInstalledVersion = useCallback(async () => {
    const backend = backendRef.current;
    if (!target) {
      addLog("WARN", "Connect a Pinecil over USB before reading the installed version.");
      return;
    }
    if (!backend?.readInstalledFirmwareVersion) {
      addLog("WARN", "Installed-version reads are only available for Pinecil V2 BLISP connections.");
      return;
    }
    preserveDoneOnDisconnectRef.current = false;
    setBusy(true);
    setVersionReadBusy(true);
    keepFlashStatusRef.current = false;
    setFailure(undefined);
    setPhase("detect");
    setProgress(0);
    addLog("INFO", "Reading installed firmware and boot ROM versions.");
    try {
      const connectedAt = target.connectedAt;
      const { version, bytesScanned, bootRomVersion } = await backend.readInstalledFirmwareVersion(setProgressFromEvent);
      setTarget((current) => (
        current?.connectedAt === connectedAt
          ? { ...current, installedFirmwareVersion: version, bootRomVersion }
          : current
      ));
      setVersionInfoRead(true);
      setPhase("done");
      setProgress(100);
      if (version) {
        addLog(
          "OK",
          bootRomVersion
            ? `Installed IronOS version: ${version}; Boot ROM ${bootRomVersion} (found within ${bytesScanned.toLocaleString()} bytes).`
            : `Installed IronOS version: ${version} (found within ${bytesScanned.toLocaleString()} bytes).`
        );
      } else {
        addLog("WARN", `Scanned ${bytesScanned.toLocaleString()} bytes of flash and did not find an IronOS version string.`);
        if (bootRomVersion) addLog("OK", `Boot ROM ${bootRomVersion}.`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unable to read installed firmware version.";
      fail(message, { detail: message });
    } finally {
      setVersionReadBusy(false);
      setBusy(false);
    }
  }, [addLog, backendRef, fail, preserveDoneOnDisconnectRef, setProgressFromEvent, target]);

  const connectBluetoothDemo = useCallback(() => {
    clearUsbState();
    bleRef.current = undefined;
    setBleClient(undefined);
    setBleSessionId((id) => id + 1);
    const snapshot = makeMockBleSnapshot();
    setBleSnapshot(snapshot);
    resetBleSettings(snapshot);
    setBleDemo(true);
    setMode("ble");
    setPhase("detect");
    setProgress(0);
    addLog("OK", `${snapshot.deviceName} connected via Bluetooth.`);
  }, [addLog, bleRef, clearUsbState, resetBleSettings]);

  const usbConnected = Boolean(target);
  const bluetoothConnected = Boolean(bleSnapshot);
  const usbConnectBusy = busy && phase === "connect";
  const bluetoothBusy = busy && (mode === "ble" || mode === "ble-settings");
  const activityPulse = usbConnectBusy || bluetoothBusy || bluetoothConnected;
  const connected = usbConnected || bluetoothConnected;
  const connectionKind = usbConnected ? "usb" : bluetoothConnected ? "bluetooth" : undefined;
  const v1Connected = connectionKind === "usb" && target?.model === "v1";
  const bluetoothLabel = bluetoothConnected ? "Connected" : "Disconnected";
  const modeAvailability = useMemo(() => modeAvailabilityFor(connectionKind, v1Connected), [connectionKind, v1Connected]);
  const unavailableReason = mode ? modeAvailability[mode] : undefined;
  const needsUsbForMode = mode === "firmware" || mode === "logo";
  const needsBluetoothForMode = mode === "ble" || mode === "ble-settings";
  // The iron restarted after a flash, which is not the same as a lost connection.
  const restarted = Boolean(flashOutcome) && !connected;
  const showSplash = !connected || Boolean(unavailableReason);
  const splashTitle = !connected ? "Connect a Pinecil" : "Page unavailable";
  const splashMessage = !connected
    ? "Choose USB for flashing or Bluetooth for telemetry and settings."
    : `${unavailableReason ?? "This page is unavailable for the current connection."} Disconnect before switching connection modes.`;
  const changeMode = useCallback((nextMode: Mode) => {
    const disabledReason = modeAvailability[nextMode];
    if (disabledReason) {
      addLog("WARN", disabledReason);
      return;
    }
    setFlashOutcome(undefined);
    setMode(nextMode);
  }, [addLog, modeAvailability]);
  const dismissOutcome = useCallback(() => {
    setFlashOutcome(undefined);
    setProgress(0);
    setPhase(target ? "select" : "connect");
    if (!target) setMode(undefined);
  }, [target]);

  const stagedCount = bleDrafts.filter((draft) => draft.dirty).length;
  const pendingSettings = stagedCount > 0 || bleUnsaved;
  const requestDisconnect = useCallback(() => {
    if (pendingSettings) setConfirmingDisconnect(true);
    else void disconnectTarget();
  }, [disconnectTarget, pendingSettings]);

  const canRetryFlash = Boolean(target) && !busy && (failure?.retry === "firmware"
    ? flashReady
    : failure?.retry === "bootLogo" && safetyReady && !logoBusy && Boolean(generatedLogo || logoDfuFile));
  const modeHelp = target?.bootloader
    ? bluetoothConnected
      ? "USB flash mode is ready for flashing. Bluetooth may still be connected, but settings are changed in normal powered mode."
      : ""
    : bluetoothConnected
      ? usbConnected
        ? "Normal powered mode is ready for Bluetooth settings while USB can remain connected for power."
        : ""
      : "Use USB flash mode for flashing. Use normal powered mode for Bluetooth settings.";
  // What we show under the device name. Bluetooth talks to running IronOS so
  // we get a build id. USB BLISP can read versions on demand to recover the
  // installed IronOS version and the BL70x boot ROM version. Both lines render
  // in the sidebar only after the explicit read so the user can compare
  // "currently installed" vs the version they're about to flash.
  const sidebarFirmwareVersion =
    bleSnapshot?.buildId
      ?? (target?.transport === "demo" ? "v2.23-demo" : undefined)
      ?? target?.installedFirmwareVersion;
  const sidebarBootRomVersion = target?.bootRomVersion;
  const canReadInstalledVersion =
    target?.transport === "webserial-blisp" && !versionInfoRead;
  const mobileModel = target?.model ?? (bluetoothConnected ? "v2" : undefined);
  const mobileTransport = usbConnected ? "USB" : bluetoothConnected ? "Bluetooth" : undefined;
  const mobileDisplayName = mobileModel && mobileTransport
    ? `Pinecil ${mobileModel.toUpperCase()} connected via ${mobileTransport}`
    : restarted ? "Pinecil left flash mode" : "No device connected";
  const mobileModeLine = connected
    ? [
        sidebarFirmwareVersion ? `Firmware ${sidebarFirmwareVersion}` : undefined,
        sidebarBootRomVersion ? `Boot ROM ${sidebarBootRomVersion}` : undefined,
        target?.bootloader ? "Flash mode" : "Normal mode"
      ]
        .filter(Boolean)
        .join(" / ")
    : undefined;

  const usbConnectDisabled = busy || (browserCapable !== null && !browserSupport.webUsb && !browserSupport.webSerial);
  const bluetoothConnectDisabled = busy || (browserCapable !== null && !browserSupport.webBluetooth);

  const unavailableConnections = [
    !browserSupport.webUsb ? "USB flashing for Pinecil V1" : undefined,
    !browserSupport.webSerial ? "USB flashing for Pinecil V2" : undefined,
    !browserSupport.webBluetooth ? "Bluetooth telemetry and settings" : undefined
  ].filter(Boolean);

  const workspaceStateKey = flashOutcome ? "flash-result" : showSplash
    ? `splash-${connected ? "unavailable" : "disconnected"}-${needsUsbForMode ? "usb" : needsBluetoothForMode ? "ble" : "any"}`
    : connectionKind === "bluetooth" ? "workspace-bluetooth" : `workspace-${connectionKind ?? "none"}-${mode ?? "none"}`;

  return (
    <div className="app-layout">
      <Sidebar
        bluetoothLabel={bluetoothLabel}
        busy={busy}
        canReadInstalledVersion={canReadInstalledVersion}
        firmwareVersion={sidebarFirmwareVersion}
        bootRomVersion={sidebarBootRomVersion}
        modeAvailability={modeAvailability}
        modeHelp={modeHelp}
        mode={mode}
        onDisconnect={requestDisconnect}
        onMode={changeMode}
        onReadInstalledVersion={readInstalledVersion}
        onTheme={setTheme}
        readingInstalledVersion={versionReadBusy}
        restarted={restarted}
        target={target}
        theme={theme}
      />

      <div className="main">
        <header className="mobile-connection-header">
          <div className="mobile-connection-copy">
            <div className="mobile-device-name" data-connected={connected ? "true" : restarted ? "restarted" : "false"}>
              <span className="sidebar-connection-indicator" aria-hidden="true">
                <span className="sidebar-connection-dot" />
              </span>
              <span className="fade-in" key={mobileDisplayName}>{mobileDisplayName}</span>
            </div>
            {mobileModeLine ? <div className="mobile-device-meta fade-in" key={mobileModeLine}>{mobileModeLine}</div> : null}
          </div>
          <div className="mobile-connection-actions">
            {canReadInstalledVersion ? (
              <button className="btn btn-compact" disabled={busy} onClick={readInstalledVersion} type="button">
                {versionReadBusy ? <Loader2 className="spin" size={13} /> : <RefreshCw size={13} />}
                {versionReadBusy ? "Reading firmware" : "Read firmware"}
              </button>
            ) : null}
            {connected ? (
              <button
                className="btn btn-compact"
                disabled={busy}
                onClick={requestDisconnect}
                type="button"
              >
                <Unplug size={13} />
                Disconnect device
              </button>
            ) : null}
          </div>
        </header>

        <div className="main-content">
          {browserCapable !== null && unavailableConnections.length > 0 ? (
            <section className="browser-notice splash-card" role="alert">
              <span className="browser-notice-icon"><AlertTriangle size={18} /></span>
              <div className="browser-notice-body splash-card-body">
                <h3>{browserCapable ? "Some connection methods are unavailable" : "Device connections are unavailable"}</h3>
                <p>
                  This browser cannot use: {unavailableConnections.join("; ")}.{' '}
                  {browserCapable ? "You can still use the enabled connection methods." : "Try desktop Chrome or Edge, and open the app over HTTPS or localhost."}
                </p>
              </div>
            </section>
          ) : null}

          {flashing ? (
            <p className="callout callout-warning" role="status">
              Flashing in progress. Keep the USB cable connected, this tab open and the computer awake.
            </p>
          ) : null}

          <div className="workspace-state fade-in" data-state={flashOutcome ? "result" : showSplash ? "splash" : "workspace"} key={workspaceStateKey}>
            {flashOutcome ? (
              <FlashResultPanel onDone={dismissOutcome} outcome={flashOutcome} />
            ) : showSplash ? (
              <WorkspaceSplash
                busy={busy}
                bluetoothConnectDisabled={bluetoothConnectDisabled}
                usbConnectDisabled={usbConnectDisabled}
                message={splashMessage}
                onConnectBluetoothDemo={connectBluetoothDemo}
                onConnectBluetooth={connectBluetoothOnly}
                onConnectDemo={connectDemo}
                onConnectPinecil={connectPinecil}
                showBluetoothActions={!connected && !v1Connected && (!connected || needsBluetoothForMode)}
                showConnectAction={!connected}
                showUsbActions={!connected && (!connected || needsUsbForMode)}
                title={splashTitle}
              />
            ) : (
              <>
                {mode === "firmware" ? (
                  <FirmwarePanel
                    busy={busy}
                    channelReleases={channelReleases}
                    flashReady={flashReady}
                    unavailableReason={firmwareUnavailable}
                    language={language}
                    languages={languages}
                    onChannel={setReleaseChannel}
                    onFlash={() => runFlash("firmware")}
                    onLanguage={setLanguage}
                    onPrereleaseConfirmed={(confirmed) => setPrereleaseConfirmedFor(confirmed ? prereleaseKey : undefined)}
                    onRelease={setSelectedReleaseTag}
                    onSafetyChange={setConfirmations}
                    prereleaseConfirmed={prereleaseConfirmed}
                    releaseChannel={releaseChannel}
                    selectedRelease={selectedRelease}
                    selectedReleaseTag={selectedReleaseTag}
                    safety={confirmations}
                    target={target}
                  />
                ) : null}

                {mode === "logo" ? (
                  <LogoStudio
                    busy={busy}
                    converting={logoBusy}
                    canEditImage={canEditImage}
                    error={logoError}
                    generatedLogo={generatedLogo}
                    imagePan={logoPan}
                    invert={logoInvert}
                    logoDfuFile={logoDfuFile}
                    onDownload={downloadLogo}
                    onErase={restoreDefaultLogo}
                    onFlash={() => runFlash("bootLogo")}
                    onImageFile={onLogoImageFile}
                    onImagePan={setLogoPan}
                    onInvert={setLogoInvert}
                    onLogoDfuFile={onLogoDfuFile}
                    onSafetyChange={setConfirmations}
                    onThreshold={setLogoThreshold}
                    safety={confirmations}
                    safetyReady={safetyReady}
                    target={target}
                    threshold={logoThreshold}
                  />
                ) : null}

                {bleSnapshot && (mode === "ble" || mode === "ble-settings") ? (
                  <BleWorkspace
                    addLog={addLog}
                    client={bleClient}
                    demo={bleDemo}
                    key={bleSessionId}
                    settings={{
                      busy, drafts: bleDrafts, onApply: () => applyBleDrafts(), onApplyAndSave: () => applyBleDrafts(true), onDraftChange: updateBleDraft, onSave: saveBle,
                      onRefresh: refreshBleSettings, canRefresh: !bleDemo, unsaved: bleUnsaved,
                      needsRefresh: bleNeedsRefresh, error: bleSettingsError
                    }}
                    snapshot={bleSnapshot}
                    view={mode}
                  />
                ) : null}
              </>
            )}
          </div>
        </div>

        <ProjectFooter className="mobile-footer" />

        <div className="activity-panel-outer">
          <ActivityLog
            failure={failure && { ...failure, onRetry: failure.retry && canRetryFlash ? () => runFlash(failure.retry!) : undefined }}
            logs={logs}
            onClear={() => setLogs([])}
            onOpenChange={setActivityOpen}
            open={activityOpen}
            phase={phase}
            pulse={activityPulse}
            progress={progress}
          />
        </div>
      </div>

      {confirmingDisconnect ? (
        <ConfirmDialog
          cancelLabel="Stay connected"
          confirmLabel="Disconnect anyway"
          message={stagedCount
            ? `${stagedCount === 1 ? "1 setting change has" : `${stagedCount} setting changes have`} not been applied and will be discarded.${bleUnsaved ? " Changes you applied but did not save to flash will be lost when the iron restarts." : ""}`
            : "The changes you applied are not saved to flash. They will be lost when the iron restarts."}
          onCancel={() => setConfirmingDisconnect(false)}
          onConfirm={() => { setConfirmingDisconnect(false); void disconnectTarget(); }}
          title="Disconnect without saving?"
        />
      ) : null}
    </div>
  );
}

"use client";

import { useCallback, useEffect, useRef } from "react";
import type { FlasherBackend } from "@/lib/types";
import type { PinecilBleClient } from "@/lib/ble/pinecil-ble";
import type { WebSerialBlispFlasher } from "@/lib/protocol/blisp";
import type { WebUsbDfuFlasher } from "@/lib/protocol/dfu";
import type { LogLine } from "@/components/activity-log";

export function useHardwareSession(addLog: (level: LogLine["level"], message: string) => void) {
  const backendRef = useRef<FlasherBackend | undefined>(undefined);
  const bleRef = useRef<PinecilBleClient | undefined>(undefined);
  const preserveDoneOnDisconnectRef = useRef(false);
  const disconnectListenerRef = useRef<() => void>(() => undefined);
  const attachBackend = useCallback((backend: WebSerialBlispFlasher | WebUsbDfuFlasher) => {
    backendRef.current = backend;
    backend.onDisconnect = () => {
      if (backendRef.current !== backend) return;
      if (!preserveDoneOnDisconnectRef.current) addLog("WARN", "USB cable disconnected.");
      disconnectListenerRef.current();
    };
    backend.onWillReset = () => {
      if (backendRef.current === backend) preserveDoneOnDisconnectRef.current = true;
    };
    if ("onLog" in backend) backend.onLog = (level, message, options) => {
      if (backendRef.current !== backend) return;
      if (!options?.trace || process.env.NODE_ENV !== "production") addLog(level, message);
    };
  }, [addLog]);

  useEffect(() => () => {
    const backend = backendRef.current;
    const bluetooth = bleRef.current;
    backendRef.current = undefined;
    bleRef.current = undefined;
    void backend?.close().catch(() => undefined);
    bluetooth?.disconnect();
  }, []);

  return { backendRef, bleRef, preserveDoneOnDisconnectRef, disconnectListenerRef, attachBackend };
}

"use client";

import { useSyncExternalStore } from "react";

const WEB_USB = 1;
const WEB_SERIAL = 2;
const WEB_BLUETOOTH = 4;

// Support cannot change while the page is open.
const subscribe = () => () => undefined;
const detect = () =>
  (navigator.usb ? WEB_USB : 0) | (navigator.serial ? WEB_SERIAL : 0) | (navigator.bluetooth ? WEB_BLUETOOTH : 0);

export function useBrowserSupport() {
  const support = useSyncExternalStore<number | null>(subscribe, detect, () => null);
  return {
    webUsb: Boolean((support ?? 0) & WEB_USB),
    webSerial: Boolean((support ?? 0) & WEB_SERIAL),
    webBluetooth: Boolean((support ?? 0) & WEB_BLUETOOTH),
    // Null until the page has loaded in a browser.
    capable: support === null ? null : support > 0
  };
}

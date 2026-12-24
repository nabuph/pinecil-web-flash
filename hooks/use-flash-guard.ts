"use client";

import { useEffect } from "react";

// While a flash is running, ask before the tab closes and keep the screen (and so
// the computer) awake.
export function useFlashGuard(active: boolean) {
  useEffect(() => {
    if (!active) return;
    let released = false;
    let lock: WakeLockSentinel | undefined;

    const confirmLeave = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    const acquire = async () => {
      // The browser drops the lock whenever the page is hidden, so this also runs
      // on return. Flashing continues without it if the request is refused.
      if (document.hidden || !navigator.wakeLock) return;
      try {
        const sentinel = await navigator.wakeLock.request("screen");
        if (released) void sentinel.release().catch(() => undefined);
        else lock = sentinel;
      } catch { /* Not available, for example on low battery. */ }
    };

    window.addEventListener("beforeunload", confirmLeave);
    document.addEventListener("visibilitychange", acquire);
    void acquire();
    return () => {
      released = true;
      window.removeEventListener("beforeunload", confirmLeave);
      document.removeEventListener("visibilitychange", acquire);
      void lock?.release().catch(() => undefined);
    };
  }, [active]);
}

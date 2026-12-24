"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { ThemePreference } from "@/components/sidebar";

const STORAGE_KEY = "pinecil-theme";
const listeners = new Set<() => void>();

function readTheme(): ThemePreference {
  const stored = window.localStorage.getItem(STORAGE_KEY);
  return stored === "light" || stored === "dark" ? stored : "system";
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useTheme(): [ThemePreference, (theme: ThemePreference) => void] {
  // The static page is built without a saved choice, so it starts as "system".
  const theme = useSyncExternalStore<ThemePreference>(subscribe, readTheme, () => "system");

  const setTheme = useCallback((next: ThemePreference) => {
    window.localStorage.setItem(STORAGE_KEY, next);
    listeners.forEach((listener) => listener());
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const applyTheme = () => {
      const resolved = theme === "system" ? (media.matches ? "dark" : "light") : theme;
      document.documentElement.dataset.theme = resolved;
      document.documentElement.style.colorScheme = resolved;
    };
    applyTheme();
    if (theme !== "system") return;
    media.addEventListener("change", applyTheme);
    return () => media.removeEventListener("change", applyTheme);
  }, [theme]);

  return [theme, setTheme];
}

import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useFlashGuard } from "@/hooks/use-flash-guard";
import { delay } from "@/lib/utils/delay";

const setHidden = (hidden: boolean) => Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
const leaveIsBlocked = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

afterEach(() => {
  setHidden(false);
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: undefined });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("blocks leaving and holds a wake lock only while flashing", async () => {
  const release = vi.fn(async () => undefined);
  const request = vi.fn(async () => ({ release }));
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
  const { rerender } = renderHook(({ active }) => useFlashGuard(active), { initialProps: { active: false } });
  expect(leaveIsBlocked()).toBe(false);
  await act(async () => rerender({ active: true }));
  expect(leaveIsBlocked()).toBe(true);
  expect(request).toHaveBeenCalledTimes(1);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => rerender({ active: false }));
  expect(leaveIsBlocked()).toBe(false);
  expect(release).toHaveBeenCalled();
});

it("still protects the page when wake locks are refused", async () => {
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: vi.fn().mockRejectedValue(new Error("no")) } });
  await act(async () => { renderHook(() => useFlashGuard(true)); });
  expect(leaveIsBlocked()).toBe(true);
});

it("paces writes with a worker timer only while the tab is hidden", async () => {
  const posted: unknown[] = [];
  class FakeWorker {
    onmessage?: (event: { data: number }) => void;
    postMessage([id, ms]: [number, number]) {
      posted.push(ms);
      queueMicrotask(() => this.onmessage?.({ data: id }));
    }
  }
  vi.stubGlobal("Worker", FakeWorker);
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:timer" });
  await delay(1);
  expect(posted).toEqual([]);
  setHidden(true);
  await Promise.all([delay(5), delay(10)]);
  expect(posted).toEqual([5, 10]);
});

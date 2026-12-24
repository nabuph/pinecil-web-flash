import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useBleTelemetry } from "@/hooks/use-ble-telemetry";
import type { PinecilBleClient } from "@/lib/ble/pinecil-ble";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const tick = (milliseconds: number) => act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); });

it("retries transient telemetry failures and marks recovery", async () => {
  const telemetry = { tipTempC: 23 };
  const read = vi.fn().mockRejectedValueOnce(new Error("busy")).mockResolvedValue(telemetry);
  const receive = vi.fn();
  const log = vi.fn();
  const client = { readLiveTelemetry: read } as unknown as PinecilBleClient;
  const { result } = renderHook(() => useBleTelemetry(client, false, true, receive, log));
  await tick(1000);
  expect(result.current.stale).toBe(true);
  expect(result.current.retrying).toBe(true);
  await tick(2000);
  expect(receive).toHaveBeenCalledWith(telemetry);
  expect(result.current.stale).toBe(false);
  expect(log).toHaveBeenCalledWith("OK", "Bluetooth telemetry resumed.");
});

it("ignores late reads after disconnection", async () => {
  let resolveRead!: (value: Record<string, number>) => void;
  const read = vi.fn().mockImplementation(() => new Promise((resolve) => { resolveRead = resolve; }));
  const receive = vi.fn();
  const log = vi.fn();
  const client = { readLiveTelemetry: read } as unknown as PinecilBleClient;
  const { rerender } = renderHook(({ connected }) => useBleTelemetry(client, false, connected, receive, log), { initialProps: { connected: true } });
  await tick(1000);
  rerender({ connected: false });
  await act(async () => resolveRead({ tipTempC: 23 }));
  await tick(10000);
  expect(receive).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledOnce();
});

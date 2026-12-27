import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppShell } from "@/components/app-shell";
import type { FlashResult, FlashTarget } from "@/lib/types";
import { sha256Hex } from "@/lib/utils/hash";

const firmware = new Uint8Array([1, 2, 3, 4]);

type FakeIron = {
  onDisconnect(source: FakeIron): void;
  onWillReset(source: FakeIron): void;
  finish(result: FlashResult): void;
  lose(error: Error): void;
  flash: ReturnType<typeof vi.fn>;
};
const irons = vi.hoisted(() => [] as unknown[]);
const iron = () => irons.at(-1) as FakeIron;

vi.mock("@/lib/firmware/download", () => ({ downloadAssetBytes: vi.fn(async () => firmware) }));
vi.mock("@/lib/protocol/blisp", () => ({
  WebSerialBlispFlasher: class {
    onDisconnect = () => undefined;
    onWillReset = () => undefined;
    finish!: (result: FlashResult) => void;
    lose!: (error: Error) => void;
    constructor() { irons.push(this); }
    connect = async (): Promise<FlashTarget> => ({
      model: "v2", transport: "webserial-blisp", label: "Pinecil V2", bootloader: "BL70x", connectedAt: `connection-${irons.length}`
    });
    flash = vi.fn(() => new Promise<FlashResult>((resolve, reject) => { this.finish = resolve; this.lose = reject; }));
    close = async () => undefined;
  }
}));

beforeEach(async () => {
  irons.length = 0;
  const sha256 = await sha256Hex(firmware);
  const files = ["EN", "DE"].map((language) => ({ language, size: 4, sha256, url: `firmware/v2.23/Pinecilv2_${language}.bin` }));
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ releases: [{
    tag_name: "v2.23", name: "IronOS", prerelease: false, draft: false, published_at: "2026-01-01", html_url: "https://example.test/release",
    assets: [{ id: 1, name: "Pinecilv2.zip", files }]
  }] }) })));
  Object.defineProperty(window, "matchMedia", {
    configurable: true, value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  });
  Object.defineProperty(navigator, "serial", { configurable: true, value: {} });
});
afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, "serial", { configurable: true, value: undefined });
});

const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
const status = () => document.querySelector(".activity-phase")!.textContent;

async function startFlash() {
  await act(async () => { render(<AppShell />); });
  await click("Connect USB");
  for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
  await click("Flash Firmware");
  await vi.waitFor(() => expect(iron().flash).toHaveBeenCalled());
}

it("shows the result after the iron restarts, and clears the safety checks for the next connection", async () => {
  await startFlash();
  await act(async () => {
    iron().onWillReset(iron());
    iron().onDisconnect(iron());
    iron().finish({ ok: true, message: "Done.", installedFirmwareVersion: "v2.23" });
  });
  expect(screen.getByRole("heading", { name: "Firmware installed" })).toBeInTheDocument();
  expect(screen.getByText(/IronOS v2.23 \(EN\)/)).toBeInTheDocument();
  expect(screen.getAllByText("Pinecil left flash mode")).toHaveLength(2);
  expect(screen.queryByText("No device connected")).not.toBeInTheDocument();
  expect(status()).toBe("Complete");

  await click("Done");
  expect(screen.getByRole("heading", { name: "Connect a Pinecil" })).toBeInTheDocument();
  expect(status()).toBe("Waiting for device");
  await click("Connect USB");
  for (const checkbox of screen.getAllByRole("checkbox")) expect(checkbox).not.toBeChecked();
});

it("shows why a flash failed in the activity bar and can run it again", async () => {
  await startFlash();
  await act(async () => iron().lose(new Error("Erase timed out.")));
  expect(status()).toBe("Flash failed");
  expect(document.querySelector(".activity-failure")).toHaveTextContent("Erase timed out.");
  await click("Try again");
  await vi.waitFor(() => expect(iron().flash).toHaveBeenCalledTimes(2));
  expect(screen.queryByText("Flash failed")).not.toBeInTheDocument();
});

it.each(["before", "after", "together with"])("keeps the reason when the cable is lost %s the failure", async (order) => {
  await startFlash();
  const unplug = () => iron().onDisconnect(iron());
  const reject = () => iron().lose(new Error("Serial port closed."));
  if (order === "together with") await act(async () => { unplug(); reject(); });
  else for (const step of order === "before" ? [unplug, reject] : [reject, unplug]) await act(async () => step());
  expect(status()).toBe("Flash failed");
  expect(document.querySelector(".activity-failure")).toHaveTextContent("Serial port closed.");
  expect(screen.getByRole("heading", { name: "Connect a Pinecil" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
});

it("goes back to waiting when the cable is pulled after the failure was dismissed", async () => {
  await startFlash();
  await act(async () => iron().lose(new Error("Erase timed out.")));
  await act(async () => { fireEvent.change(screen.getByRole("combobox", { name: "Language" }), { target: { value: "DE" } }); });
  expect(status()).toBe("Ready to flash");
  await act(async () => iron().onDisconnect(iron()));
  expect(status()).toBe("Waiting for device");
});

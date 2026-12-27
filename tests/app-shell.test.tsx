import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/app-shell";

describe("AppShell connection actions", () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ releases: [{
      tag_name: "v2.23", name: "IronOS", prerelease: false, draft: false, published_at: "2026-01-01", html_url: "https://example.test/release",
      assets: [{ id: 1, name: "Pinecilv2.zip", files: [{ language: "EN", size: 1, sha256: "0", url: "firmware/v2.23/Pinecilv2_EN.bin" }] }]
    }] }) })));
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }))
    });
    Object.defineProperty(navigator, "serial", {
      configurable: true,
      value: undefined
    });
    Object.defineProperty(navigator, "usb", {
      configurable: true,
      value: undefined
    });
    Object.defineProperty(navigator, "bluetooth", {
      configurable: true,
      value: undefined
    });
    document.body.classList.remove("fades-ready");
  });

  it("adds .fades-ready to body after mount so subsequent remounts can fade in", async () => {
    expect(document.body).not.toHaveClass("fades-ready");

    await act(async () => {
      render(<AppShell />);
    });

    // The mount effect tags the body so CSS @starting-style fires for
    // any .fade-in element inserted after the initial paint. The
    // selector is `.fades-ready .fade-in`, so elements rendered during
    // the very first commit don't match and don't fade.
    expect(document.body).toHaveClass("fades-ready");
  });

  it("connects the USB demo target from the splash controls", async () => {
    await act(async () => {
      render(<AppShell />);
    });

    act(() => {
      fireEvent.click(screen.getAllByRole("button", { name: "USB demo" }).at(-1)!);
    });

    expect(screen.getAllByText("Pinecil V2 connected via USB")).toHaveLength(2);
    // Sidebar shows "Flash mode" on its own line; mobile header collapses
    // the meta into a single slash-separated string. Both should be present.
    expect(screen.getByText("Flash mode")).toBeInTheDocument();
    expect(screen.getAllByText(/Flash mode/).length).toBeGreaterThanOrEqual(2);
  });

  it("reads the installed firmware version from the sidebar on demand", async () => {
    const versionBytes = new TextEncoder().encode("build v2.23");
    const chunks = [
      new Uint8Array([0x4f, 0x4b]),
      new Uint8Array([0x4f, 0x4b]),
      new Uint8Array([0x04, 0x00]),
      new Uint8Array([1, 2, 3, 4]),
      new Uint8Array([0x4f, 0x4b]),
      new Uint8Array([0x04, 0x00]),
      new Uint8Array([0xff, 0xff, 0xff, 0xff]),
      new Uint8Array([0x4f, 0x4b]),
      new Uint8Array([versionBytes.length, 0x00]),
      versionBytes
    ];
    const port = {
      open: vi.fn(async () => undefined),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      close: vi.fn(async () => undefined),
      getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x55d4 }),
      readable: new ReadableStream<Uint8Array>({
        pull(controller) {
          const chunk = chunks.shift();
          if (chunk) controller.enqueue(chunk);
          else controller.close();
        }
      }),
      writable: new WritableStream<Uint8Array>()
    };
    Object.defineProperty(navigator, "serial", {
      configurable: true,
      value: { requestPort: vi.fn(async () => port) }
    });

    await act(async () => {
      render(<AppShell />);
    });

    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "Connect USB" }).at(-1)!);
    });

    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: "Read firmware" })[0]).toBeInTheDocument();
    });
    expect(screen.queryByText("Firmware v2.23")).not.toBeInTheDocument();
    expect(screen.queryByText("Boot ROM 1.2.3.4")).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "Read firmware" })[0]);
    });

    await waitFor(() => {
      expect(screen.getByText("Firmware v2.23")).toBeInTheDocument();
    });
    expect(screen.getByText("Boot ROM 1.2.3.4")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Read firmware" })).not.toBeInTheDocument();
  });

  it("connects the Bluetooth demo target from the splash controls", async () => {
    await act(async () => {
      render(<AppShell />);
    });

    act(() => {
      fireEvent.click(screen.getAllByRole("button", { name: "Bluetooth demo" }).at(-1)!);
    });

    expect(screen.getAllByText("Pinecil V2 connected via Bluetooth")).toHaveLength(2);
    expect(screen.getByText("Firmware v2.23-demo")).toBeInTheDocument();
  });

  it("logs when Chrome closes the USB chooser without a selected device", async () => {
    Object.defineProperty(navigator, "serial", {
      configurable: true,
      value: {
        getPorts: vi.fn(async () => []),
        requestPort: vi.fn(async () => {
          throw Object.assign(new Error("No port selected"), { name: "NotFoundError" });
        })
      }
    });

    await act(async () => {
      render(<AppShell />);
    });

    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "Connect USB" }).at(-1)!);
    });

    await waitFor(() => {
      expect(screen.getByText(/Chrome closed the USB device chooser/)).toBeInTheDocument();
    });
  });
  it("disables firmware flashing when the selected channel has no releases", async () => {
    render(<AppShell />);
    fireEvent.click(screen.getByRole("button", { name: "USB demo" }));
    await screen.findByRole("option", { name: "v2.23" });
    fireEvent.change(screen.getByRole("combobox", { name: "Channel" }), { target: { value: "prerelease" } });
    for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
    expect(screen.getByRole("combobox", { name: "Release" })).toHaveValue("");
    expect(screen.getByRole("button", { name: "Flash Firmware" })).toBeDisabled();
    expect(screen.getByText(/No compatible releases in this channel/)).toBeInTheDocument();
  });

  it("allows USB when Bluetooth is unavailable and explains the specific limitation", async () => {
    Object.defineProperty(navigator, "serial", { configurable: true, value: {} });
    render(<AppShell />);
    expect(await screen.findByText("Some connection methods are unavailable")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect USB" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Connect Bluetooth" })).toBeDisabled();
    expect(screen.queryByText("Chromium-based browser required")).not.toBeInTheDocument();
  });

  it("applies first and saves later, then clears the pending state after save", async () => {
    render(<AppShell />);
    fireEvent.click(screen.getByRole("button", { name: "Bluetooth demo" }));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const input = screen.getByRole("spinbutton", { name: "Soldering temperature" });
    const save = screen.getByRole("button", { name: "Save to flash" });
    expect(save).toBeDisabled();
    fireEvent.change(input, { target: { value: "330" } });
    expect(save).toHaveTextContent("Apply and save");
    expect(screen.getByText("1 change not applied yet.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Apply (1)" }));
    await waitFor(() => expect(save).toHaveTextContent("Save to flash"));
    await waitFor(() => expect(save).toBeEnabled());
    expect(screen.getByText(/Changes applied. Save to keep/)).toBeInTheDocument();
    fireEvent.click(save);
    await waitFor(() => expect(save).toBeDisabled());
    expect(screen.getByText("No pending changes.")).toBeInTheDocument();
  });

  it("applies and saves staged edits in one step", async () => {
    render(<AppShell />);
    fireEvent.click(screen.getByRole("button", { name: "Bluetooth demo" }));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Soldering temperature" }), { target: { value: "330" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Apply and save" })); });
    expect(screen.getByText("No pending changes.")).toBeInTheDocument();
    expect(screen.getByText("Bluetooth settings saved to device flash.")).toBeInTheDocument();
  });

  it("asks before disconnecting with settings that would be lost", async () => {
    render(<AppShell />);
    fireEvent.click(screen.getByRole("button", { name: "Bluetooth demo" }));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Soldering temperature" }), { target: { value: "330" } });
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(screen.getByRole("dialog", { name: "Disconnect without saving?" })).toHaveTextContent("1 setting change has not been applied");
    fireEvent.click(screen.getByRole("button", { name: "Stay connected" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "Soldering temperature" })).toHaveValue(330);

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Apply (1)" })); });
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("not saved to flash");
    fireEvent.click(screen.getByRole("button", { name: "Disconnect anyway" }));
    expect(screen.getByRole("heading", { name: "Connect a Pinecil" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("reports a failed Bluetooth connection as failed", async () => {
    const requestDevice = vi.fn(async () => { throw new Error("GATT server unavailable"); });
    Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice } });
    render(<AppShell />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Connect Bluetooth" })); });
    expect(requestDevice).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Activity Connection failed" })).toBeInTheDocument();
    expect(screen.queryByText("Device detected")).not.toBeInTheDocument();
  });

  it("refuses temperatures the iron cannot use in either unit", async () => {
    render(<AppShell />);
    fireEvent.click(screen.getByRole("button", { name: "Bluetooth demo" }));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const input = screen.getByRole("spinbutton", { name: "Soldering temperature" });
    const type = (value: string) => fireEvent.change(input, { target: { value } });
    expect(screen.getByText("10–450 °C")).toBeInTheDocument();
    type("451");
    expect(input).toHaveValue(320);
    expect(screen.getByRole("button", { name: "Apply changes" })).toBeDisabled();
    type("5");
    expect(input).toBeInvalid();
    fireEvent.blur(input);
    expect(input).toHaveValue(320);

    fireEvent.click(screen.getByRole("radio", { name: "°F" }));
    expect(input).toHaveValue(608);
    expect(screen.getByText("50–850 °F")).toBeInTheDocument();
    type("851");
    expect(input).toHaveValue(608);
    type("850");
    fireEvent.click(screen.getByRole("radio", { name: "°C" }));
    expect(input).toHaveValue(450);
  });
});

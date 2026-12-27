import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { LogoStudio } from "@/components/logo-studio";
import type { GeneratedLogo } from "@/lib/types";

const noop = vi.fn();
const props = {
  busy: false, converting: false, imagePan: { x: 0, y: 0, zoom: 1 }, invert: false, onDownload: noop, onErase: noop, onFlash: noop,
  onImageFile: noop, onImagePan: noop, onInvert: noop, onLogoDfuFile: noop, onSafetyChange: noop, onThreshold: noop,
  safety: [false, false, false], safetyReady: false, threshold: 128,
  target: { model: "v2", transport: "demo", label: "Demo", connectedAt: "today" } as const
};

it("names the chosen .dfu file instead of showing the placeholder logo", () => {
  render(<LogoStudio {...props} logoDfuFile={new File([], "my-logo.dfu")} />);
  expect(screen.getByText("my-logo.dfu")).toBeInTheDocument();
  expect(screen.queryByText("PINE64")).not.toBeInTheDocument();
});

it("shows the default logo, not a blank screen, when restoring", () => {
  const { container } = render(<LogoStudio {...props} generatedLogo={{ isErase: true, formatNote: "Restore file ready." } as GeneratedLogo} />);
  expect(screen.getByText("Default logo")).toBeInTheDocument();
  expect(container.querySelector("canvas")).toBeNull();
});

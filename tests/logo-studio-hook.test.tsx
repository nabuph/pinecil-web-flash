import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLogoStudio } from "@/hooks/use-logo-studio";
import { generateLogoFromImage } from "@/lib/logo/generator";
import type { FlashTarget, GeneratedLogo } from "@/lib/types";

vi.mock("@/lib/logo/generator", () => ({ generateLogoFromImage: vi.fn() }));
vi.mock("@/lib/flash/pipeline", () => ({ prepareInstall: vi.fn().mockResolvedValue({}) }));
const target: FlashTarget = { model: "v2", transport: "demo", label: "Demo", connectedAt: "today" };
const logo = (fileName: string) => ({ fileName, bytes: new Uint8Array(), pixels: new Uint8Array() } as GeneratedLogo);
const image = (name: string) => new File(["image"], name, { type: "image/png" });
const bitmap = () => ({ close: vi.fn(), width: 96, height: 16 }) as unknown as ImageBitmap;
const log = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(generateLogoFromImage).mockReset().mockImplementation(async (input) => logo(input.image?.name ?? "erase.dfu"));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const generate = () => act(async () => { await vi.advanceTimersByTimeAsync(60); });

describe("logo source lifecycle", () => {
  it("decodes once across edits and releases the bitmap on unmount", async () => {
    const decoded = bitmap();
    const decode = vi.fn().mockResolvedValue(decoded);
    vi.stubGlobal("createImageBitmap", decode);
    const { result, unmount } = renderHook(() => useLogoStudio(target, log));
    await act(async () => result.current.onLogoImageFile(image("first.png")));
    await generate();
    act(() => result.current.setLogoThreshold(170));
    expect(result.current.logoBusy).toBe(true);
    await generate();
    expect(result.current.generatedLogo?.fileName).toBe("first.png");
    expect(decode).toHaveBeenCalledTimes(1);
    expect(generateLogoFromImage).toHaveBeenLastCalledWith(expect.objectContaining({ threshold: 170 }), decoded);
    unmount();
    expect(decoded.close).toHaveBeenCalledOnce();
  });

  it("clears an old output immediately and stays recoverable after invalid input", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValueOnce(bitmap()).mockRejectedValueOnce(new Error("Invalid image")));
    const { result } = renderHook(() => useLogoStudio(target, log));
    await act(async () => result.current.onLogoImageFile(image("valid.png")));
    await generate();
    expect(result.current.generatedLogo).toBeDefined();
    act(() => result.current.onLogoImageFile(image("broken.png")));
    expect(result.current.generatedLogo).toBeUndefined();
    await act(async () => {});
    expect(result.current.error).toBe("Invalid image");
    act(() => result.current.setLogoThreshold(180));
    expect(result.current.logoBusy).toBe(false);
    expect(result.current.error).toBe("Invalid image");
    act(() => result.current.restoreDefaultLogo());
    await generate();
    expect(result.current.generatedLogo?.fileName).toBe("erase.dfu");
  });

  it("ignores late conversion results from a replaced source", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockImplementation(async () => bitmap()));
    let resolveOld!: (value: GeneratedLogo) => void;
    vi.mocked(generateLogoFromImage).mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    const { result } = renderHook(() => useLogoStudio(target, log));
    await act(async () => result.current.onLogoImageFile(image("old.png")));
    await generate();
    await act(async () => result.current.onLogoImageFile(image("new.png")));
    await generate();
    await act(async () => resolveOld(logo("old.png")));
    expect(result.current.generatedLogo?.fileName).toBe("new.png");
  });

  it("closes a bitmap that finishes decoding after the source was replaced", async () => {
    let resolveOld!: (value: ImageBitmap) => void;
    const old = bitmap();
    vi.stubGlobal("createImageBitmap", vi.fn().mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; })));
    const { result } = renderHook(() => useLogoStudio(target, log));
    act(() => result.current.onLogoImageFile(image("old.png")));
    act(() => result.current.restoreDefaultLogo());
    await act(async () => resolveOld(old));
    expect(old.close).toHaveBeenCalledOnce();
    await generate();
    expect(result.current.generatedLogo?.fileName).toBe("erase.dfu");
  });
});

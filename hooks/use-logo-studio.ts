"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { generateLogoFromImage } from "@/lib/logo/generator";
import { prepareInstall } from "@/lib/flash/pipeline";
import type { FlashTarget, GeneratedLogo, LogoPanOffset } from "@/lib/types";
import type { LogLine } from "@/components/activity-log";

type Source = { kind: "image" | "dfu"; file: File } | { kind: "erase" };
type Status = "idle" | "working" | "ready" | "error";
const centered = { x: 0, y: 0, zoom: 1 };

export function useLogoStudio(target: FlashTarget | undefined, addLog: (level: LogLine["level"], message: string) => void) {
  const [source, setSource] = useState<Source>();
  const [bitmap, setBitmap] = useState<ImageBitmap>();
  const [generatedLogo, setGeneratedLogo] = useState<GeneratedLogo>();
  const [logoDfuFile, setLogoDfuFile] = useState<File>();
  const [logoThreshold, setThreshold] = useState(128);
  const [logoInvert, setInvert] = useState(false);
  const [logoPan, setPan] = useState<LogoPanOffset>(centered);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string>();
  const revision = useRef(0);

  const reset = useCallback(() => {
    revision.current += 1;
    setSource(undefined);
    setBitmap(undefined);
    setGeneratedLogo(undefined);
    setLogoDfuFile(undefined);
    setPan(centered);
    setStatus("idle");
    setError(undefined);
  }, []);

  // A logo belongs to one connection, because each model needs a different file.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { reset(); }, [reset, target?.connectedAt]);

  const invalidate = useCallback(() => {
    revision.current += 1;
    setStatus("working");
    setError(undefined);
  }, []);

  const choose = useCallback((next: Source) => {
    invalidate();
    setGeneratedLogo(undefined);
    setLogoDfuFile(undefined);
    setBitmap(undefined);
    setPan(centered);
    setSource(next);
  }, [invalidate]);

  // Decode once per selected image, and release it on replacement/unmount.
  useEffect(() => {
    if (source?.kind !== "image") return;
    let alive = true;
    let owned: ImageBitmap | undefined;
    void createImageBitmap(source.file).then((decoded) => {
      if (!alive) { decoded.close(); return; }
      owned = decoded;
      setBitmap(decoded);
    }).catch((error) => {
      if (!alive) return;
      const message = error instanceof Error ? error.message : "Image could not be decoded.";
      setGeneratedLogo(undefined);
      setStatus("error");
      setError(message);
      addLog("ERROR", message);
    });
    return () => { alive = false; owned?.close(); };
  }, [addLog, source]);

  useEffect(() => {
    if (!source || !target || (source.kind === "image" && !bitmap)) return;
    const build = ++revision.current;
    let alive = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          let generated: GeneratedLogo | undefined;
          if (source.kind === "dfu") {
            await prepareInstall(target, { kind: "bootLogo", fileName: source.file.name, bytes: new Uint8Array(await source.file.arrayBuffer()) });
          } else {
            generated = await generateLogoFromImage({
              model: target.model, image: source.kind === "image" ? source.file : undefined,
              erase: source.kind === "erase", threshold: logoThreshold, invert: logoInvert, imagePan: logoPan,
              animationMode: source.kind === "image" && /gif|apng/i.test(source.file.type + source.file.name) ? "animated" : "static"
            }, bitmap);
            await prepareInstall(target, { kind: "bootLogo", fileName: generated.fileName, bytes: generated.bytes });
          }
          if (!alive || revision.current !== build) return;
          setGeneratedLogo(generated);
          setLogoDfuFile(source.kind === "dfu" ? source.file : undefined);
          setStatus("ready");
          setError(undefined);
        } catch (error) {
          if (!alive || revision.current !== build) return;
          const message = error instanceof Error ? error.message : "Logo conversion failed.";
          setGeneratedLogo(undefined);
          setLogoDfuFile(undefined);
          setStatus("error");
          setError(message);
          addLog("ERROR", message);
        }
      })();
    }, 50);
    return () => { alive = false; window.clearTimeout(timer); };
    // Reading the installed version replaces `target` without changing the logo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addLog, bitmap, logoInvert, logoPan, logoThreshold, source, target?.model, target?.connectedAt]);

  return {
    reset, generatedLogo, logoDfuFile, logoThreshold, logoInvert, logoPan, error,
    logoBusy: status === "working", canEditImage: source?.kind === "image" && Boolean(bitmap),
    setLogoThreshold: (value: number) => { if (source && (source.kind !== "image" || bitmap)) invalidate(); setThreshold(value); },
    setLogoInvert: (value: boolean) => { if (source && (source.kind !== "image" || bitmap)) invalidate(); setInvert(value); },
    setLogoPan: (value: LogoPanOffset) => { if (bitmap) invalidate(); setPan(value); },
    onLogoImageFile: (file: File) => choose({ kind: "image", file }),
    onLogoDfuFile: (file: File) => choose({ kind: "dfu", file }),
    restoreDefaultLogo: () => choose({ kind: "erase" })
  };
}

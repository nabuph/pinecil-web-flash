"use client";

import { useEffect, useRef, useState } from "react";
import { CircleHelp, Download, Loader2, ShieldCheck, Upload, Zap } from "lucide-react";
import type { FlashTarget, GeneratedLogo, LogoPanOffset } from "@/lib/types";
import { EmptyConnectNotice, FileInput, SafetyChecklist } from "@/components/shared";

function PixelPreview({ height, pixels, width }: Pick<GeneratedLogo, "height" | "pixels" | "width">) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvasRef.current?.getContext("2d");
    if (!context) return;
    const image = context.createImageData(width, height);
    pixels.forEach((pixel, index) => image.data.set(pixel ? [232, 232, 232, 255] : [5, 5, 5, 255], index * 4));
    context.putImageData(image, 0, 0);
  }, [height, pixels, width]);
  return <canvas className="pixel-preview" height={height} ref={canvasRef} width={width} />;
}

export function LogoStudio({
  busy,
  converting,
  canEditImage = false,
  error,
  generatedLogo,
  imagePan,
  invert,
  logoDfuFile,
  onDownload,
  onErase,
  onFlash,
  onImageFile,
  onImagePan,
  onInvert,
  onLogoDfuFile,
  onSafetyChange,
  onThreshold,
  safety,
  safetyReady,
  target,
  threshold
}: {
  busy: boolean;
  converting: boolean;
  canEditImage?: boolean;
  error?: string;
  generatedLogo?: GeneratedLogo;
  imagePan: LogoPanOffset;
  invert: boolean;
  logoDfuFile?: File;
  onDownload(): void;
  onErase(): void;
  onFlash(): void;
  onImageFile(file: File): void;
  onImagePan(value: LogoPanOffset): void;
  onInvert(value: boolean): void;
  onLogoDfuFile(file: File): void;
  onSafetyChange(value: boolean[]): void;
  onThreshold(value: number): void;
  safety: boolean[];
  safetyReady: boolean;
  target?: FlashTarget;
  threshold: number;
}) {
  const disabled = !target || busy;
  const [isRepositioning, setIsRepositioning] = useState(false);
  const actionDisabled = disabled || converting || isRepositioning;
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startPan: LogoPanOffset;
    width: number;
    height: number;
  } | undefined>(undefined);
  const canPanImage = canEditImage && !disabled;

  const clampPan = (value: number) => Math.min(1, Math.max(-1, value));
  // Neither a ready-made .dfu nor the restore file has an image to show or edit.
  const fileOnly = Boolean(logoDfuFile || generatedLogo?.isErase);
  const zoomValue = imagePan.zoom ?? 1;
  const restoreDefaultHelpId = "restore-default-boot-logo-help";
  const restoreDefaultHelp = "Creates a .dfu file that removes the custom boot logo, so the iron shows the firmware default again.";

  const finishRepositioning = () => {
    setIsRepositioning(false);
  };

  return (
    <div className="panel-section">
      <div className="section-heading">
        <div className="section-heading-text">
          <h2>Boot Logo</h2>
          <p>Generate a 96×16 boot-logo .dfu file from any image, or flash an existing .dfu file.</p>
        </div>
      </div>

      {!target ? <EmptyConnectNotice /> : null}
      {error ? <p className="callout callout-warning" role="alert">{error} Choose another image or file to continue.</p> : null}

      <div className="section-card">
        <div className="section-card-body">
          <div className="logo-grid">
            {/* Drop zone */}
            <label
              className="drop-zone"
              onDragOver={(e) => { if (!disabled) e.preventDefault(); }}
              onDrop={(e) => {
                if (disabled) return;
                e.preventDefault();
                const file = e.dataTransfer.files?.[0];
                if (file) onImageFile(file);
              }}
            >
              {busy ? (
                <Loader2 className="spin" size={24} />
              ) : (
                <>
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                    <circle cx="8.5" cy="8.5" r="1.5"/>
                    <polyline points="21 15 16 10 5 21"/>
                  </svg>
                  <strong>Drop an image or click to browse</strong>
                  <span>PNG, JPEG, WebP, BMP · GIF/APNG uses first frame</span>
                </>
              )}
              <input
                accept="image/png,image/jpeg,image/webp,image/bmp,image/gif,image/apng,.apng"
                disabled={disabled}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onImageFile(file);
                  e.target.value = "";
                }}
                type="file"
              />
            </label>

            {/* Preview */}
            <div className="logo-preview-card">
              <div
                aria-label="96×16 logo preview"
                className="logo-screen"
                role="img"
                tabIndex={canPanImage ? 0 : undefined}
                aria-describedby={fileOnly ? undefined : "logo-position-help"}
                onKeyDown={(event) => {
                  if (!canPanImage) return;
                  const step = event.shiftKey ? 0.2 : 0.05;
                  const offsets: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
                  if (event.key === "Home") {
                    event.preventDefault();
                    onImagePan({ ...imagePan, x: 0, y: 0 });
                  } else if (offsets[event.key]) {
                    event.preventDefault();
                    const [x, y] = offsets[event.key];
                    onImagePan({ ...imagePan, x: clampPan(imagePan.x + x), y: clampPan(imagePan.y + y) });
                  }
                }}
                data-pannable={canPanImage ? "true" : "false"}
                onPointerDown={(e) => {
                  if (!canPanImage) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  dragRef.current = {
                    pointerId: e.pointerId,
                    startX: e.clientX,
                    startY: e.clientY,
                    startPan: imagePan,
                    width: rect.width,
                    height: rect.height
                  };
                  setIsRepositioning(true);
                  e.currentTarget.setPointerCapture(e.pointerId);
                  e.preventDefault();
                }}
                onPointerMove={(e) => {
                  const drag = dragRef.current;
                  if (!drag || drag.pointerId !== e.pointerId) return;
                  onImagePan({
                    x: clampPan(drag.startPan.x + ((e.clientX - drag.startX) / drag.width) * 2),
                    y: clampPan(drag.startPan.y + ((e.clientY - drag.startY) / drag.height) * 2),
                    zoom: drag.startPan.zoom ?? 1
                  });
                }}
                onPointerUp={(e) => {
                  if (dragRef.current?.pointerId === e.pointerId) {
                    dragRef.current = undefined;
                    finishRepositioning();
                  }
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
                }}
                onPointerCancel={(e) => {
                  if (dragRef.current?.pointerId === e.pointerId) {
                    dragRef.current = undefined;
                    finishRepositioning();
                  }
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
                }}
                title={canPanImage ? "Drag to reposition. Use Zoom to crop in before dragging horizontally or vertically." : undefined}
              >
                {logoDfuFile ? <span className="logo-screen-note">No preview for .dfu files</span>
                  : generatedLogo?.isErase ? <span className="logo-screen-note">Default logo</span>
                  : generatedLogo ? <PixelPreview height={generatedLogo.height} pixels={generatedLogo.pixels} width={generatedLogo.width} /> : <span>PINE64</span>}
              </div>
              <p className="logo-preview-note">
                {logoDfuFile ? <>Ready to flash: <strong>{logoDfuFile.name}</strong></> : generatedLogo?.formatNote ?? "96×16 monochrome preview"}
              </p>
              {fileOnly ? null : <p className="logo-preview-note" id="logo-position-help">Drag or use arrow keys to position. Home centers the image.</p>}
              <div className="logo-controls">
                <label className="logo-controls-label">
                  Threshold
                  <input
                    disabled={disabled || fileOnly}
                    max={240}
                    min={16}
                    onChange={(e) => onThreshold(Number(e.target.value))}
                    type="range"
                    value={threshold}
                  />
                </label>
                <label className="logo-controls-label">
                  Zoom
                  <input
                    disabled={!canPanImage}
                    max={4}
                    min={1}
                    onChange={(e) => onImagePan({ ...imagePan, zoom: Number(e.target.value) })}
                    step={0.05}
                    type="range"
                    value={zoomValue}
                  />
                </label>
                <label className="logo-controls-toggle">
                  <input
                    checked={invert}
                    disabled={disabled || fileOnly}
                    onChange={(e) => onInvert(e.target.checked)}
                    type="checkbox"
                  />
                  Invert
                </label>
              </div>
            </div>
          </div>
        </div>

        <div className="section-card-body">
          <div className="btn-row">
            <FileInput
              accept=".dfu"
              disabled={actionDisabled}
              icon={Upload}
              label="Choose existing .dfu file"
              onFile={onLogoDfuFile}
            />
            <span className="logo-restore-action">
              <button
                className="btn"
                disabled={actionDisabled}
                onClick={onErase}
                type="button"
              >
                <ShieldCheck size={14} /> Restore default boot logo
              </button>
              <span className="tooltip-anchor">
                <button
                  aria-describedby={restoreDefaultHelpId}
                  aria-label="About restoring the default boot logo"
                  className="icon-help"
                  type="button"
                >
                  <CircleHelp size={14} />
                </button>
                <span className="tooltip-bubble" id={restoreDefaultHelpId} role="tooltip">
                  {restoreDefaultHelp}
                </span>
              </span>
            </span>
          </div>
        </div>
      </div>

      <SafetyChecklist disabled={disabled} onChange={onSafetyChange} values={safety} />

      <div className="flash-action-bar">
        <button
          className="btn"
          disabled={!generatedLogo || actionDisabled}
          onClick={onDownload}
          type="button"
        >
          <Download size={14} /> Download .dfu file
        </button>
        <button
          className="btn btn-primary"
          disabled={!target || !safetyReady || actionDisabled || (!generatedLogo && !logoDfuFile)}
          onClick={onFlash}
          type="button"
        >
          {busy ? <Loader2 className="spin" size={14} /> : <Zap size={14} />}
          Flash Logo
        </button>
      </div>
    </div>
  );
}

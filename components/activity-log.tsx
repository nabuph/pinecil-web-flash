"use client";

import { CheckCircle2, ChevronDown, RotateCcw, Trash2, XCircle } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import type { FlashPhase } from "@/lib/types";

// What the bar says about the last failure: a more specific label than "Failed",
// the reason, and a way to run the same step again.
export type ActivityFailure = { label?: string; detail?: string; onRetry?(): void };

export type LogLine = { time: string; level: "INFO" | "WARN" | "ERROR" | "OK"; message: string };

const phaseLabels: Record<FlashPhase, string> = {
  connect:  "Waiting for device",
  detect:   "Device detected",
  select:   "Ready to flash",
  validate: "Validating",
  flash:    "Writing",
  verify:   "Verifying",
  done:     "Complete",
  fail:     "Failed"
};

const indeterminatePhases: FlashPhase[] = ["validate"];
const pulsingPhases: FlashPhase[] = ["detect", "validate", "verify"];

export function ActivityLog({
  failure,
  logs,
  onClear,
  onOpenChange,
  open,
  phase,
  pulse,
  progress
}: {
  failure?: ActivityFailure;
  logs: LogLine[];
  onClear(): void;
  onOpenChange(open: boolean): void;
  open: boolean;
  phase: FlashPhase;
  pulse?: boolean;
  progress: number;
}) {
  const isIndeterminate = indeterminatePhases.includes(phase);
  const fillPct = isIndeterminate ? 0 : progress;
  const activityState = phase === "done" ? "success" : phase === "fail" ? "fail" : "active";
  const isLongRunning = activityState === "active" && (pulsingPhases.includes(phase) || Boolean(pulse));
  const pulseOnly = Boolean(pulse) && activityState === "active" && phase !== "validate" && phase !== "flash" && phase !== "verify";
  const showProgressFill = !pulseOnly && (isIndeterminate || progress > 0 || activityState !== "active");
  const failed = phase === "fail";
  const phaseLabel = (failed && failure?.label) || phaseLabels[phase];
  const logListRef = useRef<HTMLDivElement>(null);
  const logId = useId();

  useEffect(() => {
    if (open && logListRef.current) {
      logListRef.current.scrollTop = logListRef.current.scrollHeight;
    }
  }, [logs, open]);

  return (
    <div className="activity-panel">
      <div className="activity-bar">
        <div className="activity-bar-main">
          <button className="activity-toggle" aria-expanded={open} aria-controls={logId}
            aria-label={`Activity ${phaseLabel}`} onClick={() => onOpenChange(!open)} type="button">
            <span className="activity-bar-toggle" data-open={open ? "true" : "false"}>
              <ChevronDown size={12} />
              Activity
            </span>
          </button>

          <div className="activity-progress-wrap" role="progressbar" aria-label={phaseLabel}
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={isIndeterminate ? undefined : Math.min(100, Math.max(0, progress))}>
            <div className="activity-progress-track" data-pulse={isLongRunning ? "true" : "false"}>
              {showProgressFill ? (
                <div
                  className="activity-progress-fill"
                  data-indeterminate={isIndeterminate ? "true" : "false"}
                  data-state={activityState}
                  style={{ width: `${fillPct}%` }}
                />
              ) : null}
            </div>
            {showProgressFill && progress > 0 && !isIndeterminate && !failed ? (
              <span className="activity-progress-label">{progress}%</span>
            ) : null}
          </div>

          <span className="activity-phase" data-state={activityState} role="status">
            {activityState === "success" ? <CheckCircle2 size={13} /> : null}
            {activityState === "fail" ? <XCircle size={13} /> : null}
            {phaseLabel}
          </span>
        </div>

        <div className="activity-bar-right">
          {open ? (
            <button
              className="btn btn-sm activity-clear-button"
              onClick={onClear}
              type="button"
            >
              <Trash2 size={12} />
              Clear log
            </button>
          ) : null}
        </div>
      </div>

      {failed && failure?.detail ? (
        <div className="activity-failure">
          <p role="alert">{failure.detail}</p>
          {failure.onRetry ? (
            <button className="btn btn-sm" onClick={failure.onRetry} type="button">
              <RotateCcw size={12} />
              Try again
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="activity-expanded" id={logId} aria-hidden={!open} data-open={open ? "true" : "false"}>
        <div className="activity-expanded-inner">
          <div className="log-list" aria-live="polite" ref={logListRef}>
            {logs.map((line, index) => (
              <p key={`${line.time}-${index}`}>
                <span className="log-time">{line.time}</span>
                <b className="log-level" data-level={line.level}>{line.level}</b>
                <span className="log-msg">{line.message}</span>
              </p>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

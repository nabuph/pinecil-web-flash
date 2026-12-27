"use client";

import { useId, useLayoutEffect, useRef } from "react";

export function ConfirmDialog({ cancelLabel, confirmLabel, message, onCancel, onConfirm, title }: {
  cancelLabel: string;
  confirmLabel: string;
  message: string;
  onCancel(): void;
  onConfirm(): void;
  title: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const messageId = useId();

  // Rendered only while open. showModal() traps focus and handles Escape. A layout
  // effect closes it before it leaves the page, which returns focus to the opener.
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      aria-describedby={messageId}
      aria-labelledby={titleId}
      className="confirm-dialog"
      onCancel={(event) => { event.preventDefault(); onCancel(); }}
      ref={ref}
    >
      <h2 id={titleId}>{title}</h2>
      <p id={messageId}>{message}</p>
      <div className="btn-row-end">
        <button className="btn btn-primary" onClick={onCancel} type="button">{cancelLabel}</button>
        <button className="btn" onClick={onConfirm} type="button">{confirmLabel}</button>
      </div>
    </dialog>
  );
}

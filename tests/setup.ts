import "@testing-library/jest-dom/vitest";

// jsdom has no modal dialogs.
if (typeof HTMLDialogElement !== "undefined" && !HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() { this.open = false; };
}

Object.defineProperty(globalThis, "crypto", {
  value: globalThis.crypto,
  writable: true
});

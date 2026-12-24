// Browsers slow setTimeout to about once a second in hidden tabs, which would
// stretch a paced firmware write from seconds to many minutes. Worker timers are
// not slowed, so use one while the page is hidden. Visible pages keep using plain
// setTimeout, which is the timing that was tested on real hardware.
let worker: Worker | undefined;
let workerFailed = false;
let nextId = 0;
const pending = new Map<number, () => void>();

function settleAll() {
  for (const resolve of pending.values()) resolve();
  pending.clear();
}

function timerWorker(): Worker | undefined {
  if (worker || workerFailed) return worker;
  if (typeof Worker === "undefined" || typeof URL.createObjectURL !== "function") return undefined;
  try {
    const source = "onmessage=(e)=>setTimeout(()=>postMessage(e.data[0]),e.data[1])";
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    worker = new Worker(url);
    worker.onmessage = (event: MessageEvent<number>) => {
      pending.get(event.data)?.();
      pending.delete(event.data);
    };
    worker.onerror = () => {
      workerFailed = true;
      worker = undefined;
      settleAll();
    };
  } catch {
    workerFailed = true;
  }
  return worker;
}

export function delay(ms: number): Promise<void> {
  const timer = typeof document !== "undefined" && document.hidden ? timerWorker() : undefined;
  if (!timer) return new Promise((resolve) => setTimeout(resolve, ms));
  return new Promise((resolve) => {
    nextId += 1;
    pending.set(nextId, resolve);
    timer.postMessage([nextId, ms]);
  });
}

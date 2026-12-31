import type { StartWorker } from "./worker-repair-search.ts";

/** Starts the real worker. The bundler finds its entry through this exact form of `new Worker`. */
export const startRepairWorker: StartWorker = (onMessage, onFailure) => {
  const worker = new Worker(new URL("./repair-worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = ({ data }: MessageEvent<unknown>) => onMessage(data);
  worker.onmessageerror = () => onFailure("A message from the worker could not be read.");
  worker.onerror = ({ message }) => {
    onFailure(message === "" || message === undefined ? "The worker could not be started." : message);
  };
  return { post: (message) => worker.postMessage(message), end: () => worker.terminate() };
};

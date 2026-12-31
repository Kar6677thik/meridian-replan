import { createRepairService } from "./repair-service.ts";

// The entry of the dedicated worker. It only connects the service to the browser.

const turns = new MessageChannel();
const waiting: (() => void)[] = [];
turns.port1.onmessage = () => waiting.shift()?.();

/** A message to itself queues behind those already waiting. Timers would do too, but browsers slow them down. */
function nextTurn(): Promise<void> {
  return new Promise((resolve) => {
    waiting.push(resolve);
    turns.port2.postMessage(null);
  });
}

const service = createRepairService((message) => self.postMessage(message), nextTurn);
self.onmessage = ({ data }: MessageEvent<unknown>) => service.receive(data);

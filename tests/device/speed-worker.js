// Run the app's own detection worker with the number of threads in this worker's address, and report what it uses.
import * as ort from "../vendor/onnxruntime/1.31.1/ort.wasm.min.isolated.mjs";

const threads = Number(new URL(self.location.href).searchParams.get("threads"));
Object.defineProperty(ort.env.wasm, "numThreads", { get: () => threads, set() {} });

let helpers = 0;
self.Worker = class extends self.Worker {
  constructor(...args) {
    super(...args);
    helpers += 1;
  }
};
// Safari has no API for a page's memory, but the size of the runtime's own memory can be read here.
const memories = [];
WebAssembly.Memory = new Proxy(WebAssembly.Memory, {
  construct(target, args) {
    const memory = Reflect.construct(target, args);
    memories.push(memory);
    return memory;
  },
});

// Messages that arrive while the app's worker loads would be lost, so keep them for it.
const early = [];
const keep = (event) => { early.push(event.data); };
self.addEventListener("message", keep);
await import("../detector-worker.js");
self.removeEventListener("message", keep);
self.addEventListener("message", ({ data }) => {
  if (data.type !== "usage") return;
  // The worker that runs the models is a thread too.
  self.postMessage({ type: "usage", threads: helpers + 1, bytes: memories.reduce((sum, { buffer }) => sum + buffer.byteLength, 0) });
});
for (const data of early) self.dispatchEvent(new MessageEvent("message", { data }));

import * as threadedRuntime from "./vendor/onnxruntime/1.31.1/ort.wasm.min.isolated.mjs";
import { fetchModelFile } from "./model-files.js";

// Start ONNX Runtime in a worker.
const runtimeFolder = new URL("./vendor/onnxruntime/1.31.1/", import.meta.url).href;
// The runtime is split by scripts/split_runtime.py, so that a browser that drops one part keeps the others.
const runtimeParts = [1, 2, 3].map((part) => `/vendor/onnxruntime/1.31.1/ort-wasm-simd-threaded.${part}.bin`);

// Browsers share memory between threads only on a page that firebase.json isolates from other origins.
// Two threads take about half the time for 10 to 20% more work. More of them mostly add work, and with it heat.
const mostThreads = self.name === "one" ? 1 : self.crossOriginIsolated ? Math.min(2, navigator.hardwareConcurrency || 1) : 1;

async function prepare(runtime, wasmBinary, threads, loadFirst) {
  Object.assign(runtime.env.wasm, {
    numThreads: threads,
    proxy: false,
    wasmBinary,
    // The names with "isolated" say that the server sends the files with the headers that threads need. Older copies
    // without them may stay in browsers for a year.
    wasmPaths: { mjs: `${runtimeFolder}ort-wasm-simd-threaded.isolated.mjs` },
    // A thread that never starts would otherwise hold up the work for good.
    initTimeout: threads > 1 ? 10000 : 0,
  });
  runtime.env.logLevel = "error";
  await loadFirst(runtime);
  return runtime;
}

// `loadFirst` gets the runtime and loads the first model, since that is what starts it.
export async function startRuntime(loadFirst) {
  const wasmBinary = await new Blob(await Promise.all(runtimeParts.map(fetchModelFile))).arrayBuffer();
  try {
    return await prepare(threadedRuntime, wasmBinary, mostThreads, loadFirst);
  } catch (error) {
    if (mostThreads === 1) throw error;
    // A runtime that failed to start cannot start again, so going on without threads takes a second copy of it.
    return prepare(await import(`${runtimeFolder}ort.wasm.min.isolated.mjs?threads=1`), wasmBinary, 1, loadFirst);
  }
}

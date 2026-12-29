// Time the app's two main models on one version of the runtime, with the same made-up picture every time.
const settings = new URL(self.location.href).searchParams;
const folders = {
  "1.26.0": { path: "runtimes/1.26.0/", script: "ort.wasm.min.mjs", glue: "ort-wasm-simd-threaded.mjs" },
  "1.31.1": { path: "../vendor/onnxruntime/1.31.1/", script: "ort.wasm.min.isolated.mjs", glue: "ort-wasm-simd-threaded.isolated.mjs" },
};
const { path, script, glue } = folders[settings.get("runtime")];
const folder = new URL(path, self.location.href).href;
const models = [["nanodet-plus-416.32998c7c.onnx", 416, "detecting"], ["u2netp-160.919dd292.onnx", 160, "outlining"]];
const settlingRuns = 5;
const timedRuns = 12;

async function read(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.arrayBuffer();
}

async function measure() {
  const ort = await import(folder + script);
  const parts = await Promise.all([1, 2, 3].map((part) => read(`${folder}ort-wasm-simd-threaded.${part}.bin`)));
  Object.assign(ort.env.wasm, {
    numThreads: Number(settings.get("threads")),
    wasmBinary: await new Blob(parts).arrayBuffer(),
    wasmPaths: { mjs: folder + glue },
  });
  const times = {};
  for (const [file, size, name] of models) {
    const model = await read(new URL(`../models/${file}`, self.location.href));
    const session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
    const picture = Float32Array.from({ length: 3 * size * size }, (_, index) => Math.sin(index * 0.37));
    times[name] = [];
    for (let run = 0; run < settlingRuns + timedRuns; run += 1) {
      const input = new ort.Tensor("float32", picture, [1, 3, size, size]);
      const startedAt = performance.now();
      await session.run({ [session.inputNames[0]]: input });
      if (run >= settlingRuns) times[name].push(performance.now() - startedAt);
    }
  }
  return times;
}

measure().then((times) => self.postMessage({ times }), (error) => self.postMessage({ error: String(error) }));

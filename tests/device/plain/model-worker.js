// Time the outline model alone, with the runtime read by the browser as it arrives, or handed over in one piece.
import * as ort from "../old/vendor/onnxruntime/ort.wasm.min.mjs";

const folder = new URL("../old/vendor/onnxruntime/", self.location.href).href;

async function measure() {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = folder;
  if (new URL(self.location.href).searchParams.has("whole")) {
    ort.env.wasm.wasmBinary = await (await fetch(`${folder}ort-wasm-simd-threaded.wasm`)).arrayBuffer();
  }
  const session = await ort.InferenceSession.create(new URL("../../models/u2netp-160.919dd292.onnx", self.location.href).href);
  const picture = Float32Array.from({ length: 3 * 160 * 160 }, (_, index) => Math.sin(index * 0.37));
  const times = [];
  for (let run = 0; run < 17; run += 1) {
    const input = new ort.Tensor("float32", picture, [1, 3, 160, 160]);
    const startedAt = performance.now();
    await session.run({ [session.inputNames[0]]: input });
    if (run >= 5) times.push(performance.now() - startedAt);
  }
  return times;
}

measure().then((times) => self.postMessage({ times: { outlining: times } }), (error) => self.postMessage({ error: String(error) }));

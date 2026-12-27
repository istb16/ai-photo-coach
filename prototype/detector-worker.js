import * as ort from "./vendor/onnxruntime/ort.wasm.min.mjs";
import { createFaceModel } from "./face-model.js";
import { createOutlineModel } from "./outline-model.js";

const modelSize = 416;
const strides = [8, 16, 32, 64];
// COCO classes the camera guides understand, with the confidence each one needs.
// docs/verification has the measurements: detection-accuracy.md for the first four, live-composition.md for the rest.
const targetClasses = new Map([
  [[0], "person", 0.39],
  [[46, 47, 48, 49, 50, 51, 52, 53, 54, 55], "food", 0.42],
  [[45], "dish", 0.45],
  [[67], "phone", 0.45],
  [[14, 15, 16, 17, 18, 19, 20, 21, 22, 23], "animal", 0.48],
  [[1, 2, 3, 4, 5, 6, 7, 8], "vehicle", 0.42],
  [[39], "drink", 0.42], // bottle
  [[40], "drink", 0.36], // wine glass
  [[41], "drink", 0.48], // cup
  [[58], "plant", 0.36], // potted plant
  [[77], "plush", 0.42], // teddy bear
  [[28, 74], "goods", 0.42], // suitcase and other bags, clock and watch
  [[25, 63], "goods", 0.48], // umbrella, laptop
  [[75], "goods", 0.6], // vase, which glasses and bags also resemble
].flatMap(([ids, kind, minimum]) => ids.map((id) => [id, { kind, minimum }])));
const sampleCount = modelSize * modelSize;
const channels = new Float32Array(sampleCount * 3);
const slowestOutline = 1500;

ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.logLevel = "error";
ort.env.wasm.wasmPaths = new URL("./vendor/onnxruntime/", import.meta.url).href;

function normalize(pixels) {
  // NanoDet was trained on images read by OpenCV, so the channels go in as blue, green, red.
  // The OpenCV Zoo demo passes RGB with these same values, which lowers the confidence.
  for (let i = 0; i < sampleCount; i += 1) {
    channels[i] = (pixels[i * 4 + 2] - 103.53) / 57.375;
    channels[sampleCount + i] = (pixels[i * 4 + 1] - 116.28) / 57.12;
    channels[sampleCount * 2 + i] = (pixels[i * 4] - 123.675) / 58.395;
  }
  return new ort.Tensor("float32", channels, [1, 3, modelSize, modelSize]);
}

function distance(boxes, offset, stride) {
  let largest = -Infinity;
  for (let bin = 0; bin < 8; bin += 1) largest = Math.max(largest, boxes[offset + bin]);
  let mass = 0;
  let weighted = 0;
  for (let bin = 0; bin < 8; bin += 1) {
    const weight = Math.exp(boxes[offset + bin] - largest);
    mass += weight;
    weighted += weight * bin;
  }
  return stride * weighted / mass;
}

function overlap(a, b) {
  const width = Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left));
  const height = Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
  const intersection = width * height;
  return intersection / (a.width * a.height + b.width * b.height - intersection);
}

function decode(outputs, content) {
  const size = (tensor) => tensor.dims.at(-1);
  const cells = (tensor) => tensor.dims.at(-2);
  const levels = Object.values(outputs);
  const scores = levels.filter((tensor) => size(tensor) === 80).sort((a, b) => cells(b) - cells(a));
  const boxes = levels.filter((tensor) => size(tensor) === 32);
  if (!scores.length || scores.length > strides.length) throw new Error("Unexpected NanoDet outputs");
  const hits = [];
  const clip = (value) => Math.max(0, Math.min(1, value));

  for (const [level, score] of scores.entries()) {
    const count = cells(score);
    const grid = Math.sqrt(count);
    const box = boxes.find((tensor) => cells(tensor) === count);
    if (!Number.isInteger(grid) || !box) throw new Error("Unexpected NanoDet grid");
    const stride = strides[level];

    for (let point = 0; point < count; point += 1) {
      const offset = point * 80;
      let confidence = 0;
      let id = -1;
      for (let label = 0; label < 80; label += 1) {
        if (score.data[offset + label] > confidence) {
          confidence = score.data[offset + label];
          id = label;
        }
      }
      const target = targetClasses.get(id);
      if (!target || confidence < target.minimum) continue;

      const x = (point % grid) * stride + (stride - 1) / 2;
      const y = Math.floor(point / grid) * stride + (stride - 1) / 2;
      const base = point * 32;
      const left = clip((x - distance(box.data, base, stride) - content.x) / content.width);
      const top = clip((y - distance(box.data, base + 8, stride) - content.y) / content.height);
      const right = clip((x + distance(box.data, base + 16, stride) - content.x) / content.width);
      const bottom = clip((y + distance(box.data, base + 24, stride) - content.y) / content.height);
      const width = right - left;
      const height = bottom - top;
      if (width < 0.045 || height < 0.045 || width * height < 0.006) continue;
      hits.push({ left, top, width, height, confidence, kind: target.kind });
    }
  }

  const picked = [];
  hits.sort((a, b) => b.confidence - a.confidence);
  for (const hit of hits) {
    if (picked.some((other) => other.kind === hit.kind && overlap(other, hit) > 0.5)) continue;
    picked.push(hit);
    if (picked.length === 12) break;
  }
  return picked;
}

let runtime;
let processing = false;
let faceModel = null;
let faceModelRequested = false;
let outlineModel = null;
let outlineModelRequested = false;
let slowOutlines = 0;

// Only pictures of people need the face model. It loads beside detection, which goes on without it if it fails.
function requestFaceModel() {
  if (faceModelRequested) return;
  faceModelRequested = true;
  createFaceModel(ort).then((model) => { faceModel = model; }, () => {});
}

async function findFaces(pixels, content) {
  requestFaceModel();
  try {
    return faceModel ? await faceModel.find(pixels, modelSize, content) : [];
  } catch {
    faceModel = null;
    return [];
  }
}

function requestOutlineModel() {
  if (outlineModelRequested) return;
  outlineModelRequested = true;
  createOutlineModel(ort).then((model) => { outlineModel = model; }, () => {});
}

function isNeeded({ point, besides }, subjects) {
  return Boolean(point) || !subjects.some(({ kind }) => !besides || besides.includes(kind));
}

// Undefined means that the model could not look, and null that nothing stands out.
async function findOutline(pixels, content, wanted, subjects) {
  requestOutlineModel();
  if (!outlineModel) return undefined;
  try {
    const startedAt = performance.now();
    const outline = await outlineModel.find(pixels, modelSize, content, wanted);
    // On a phone that needs too long for this, go on with the detector and the manual marker.
    slowOutlines = performance.now() - startedAt > slowestOutline ? slowOutlines + 1 : 0;
    if (slowOutlines === 3) outlineModel = null;
    const isPerson = !wanted.point && outline
      && subjects.some((subject) => subject.kind === "person" && overlap(subject, outline) > 0.5);
    return isPerson ? null : outline;
  } catch {
    outlineModel = null;
    return undefined;
  }
}

async function detect(pixels, content) {
  const input = normalize(pixels);
  let outputs;
  try {
    outputs = await runtime.run({ [runtime.inputNames[0]]: input });
    return decode(outputs, content);
  } finally {
    input.dispose();
    if (outputs) {
      for (const tensor of Object.values(outputs)) tensor.dispose();
    }
  }
}

self.addEventListener("message", async (event) => {
  if (event.data.type === "init") {
    if (runtime) return;
    // A subject chosen by hand needs only its outline.
    if (event.data.outlineOnly) {
      self.postMessage({ type: "ready" });
      return;
    }
    try {
      const url = new URL("./models/nanodet-416-int8.onnx", import.meta.url).href;
      runtime = await ort.InferenceSession.create(url, { executionProviders: ["wasm"] });
      self.postMessage({ type: "ready" });
    } catch {
      self.postMessage({ type: "unavailable" });
    }
    return;
  }

  if (event.data.type !== "frame" || processing) return;
  processing = true;
  try {
    const { buffer, content, findsFaces, outline: wanted } = event.data;
    const pixels = new Uint8ClampedArray(buffer);
    const subjects = runtime && !wanted?.point ? await detect(pixels, content) : [];
    const faces = findsFaces && subjects.some(({ kind }) => kind === "person") ? await findFaces(pixels, content) : [];
    const outline = wanted && isNeeded(wanted, subjects) ? await findOutline(pixels, content, wanted, subjects) : undefined;
    self.postMessage({ type: "result", subjects, faces, outline });
  } catch {
    self.postMessage({ type: "unavailable" });
  } finally {
    processing = false;
  }
});

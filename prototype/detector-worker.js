import * as ort from "./vendor/onnxruntime/1.26.0/ort.wasm.min.mjs";
import { createFaceModel } from "./face-model.js";
import { createOutlineModel } from "./outline-model.js";
import { asSubject, confirmGuesses, pickGuesses, pickToys, rateToys, strengthAt } from "./plush-finder.js";

const modelSize = 416;
const strides = [8, 16, 32, 64];
const foodClasses = [46, 47, 48, 49, 50, 51, 52, 53, 54, 55];
// COCO classes the camera guides understand, with the confidence each one needs.
// docs/verification/detection-accuracy.md has the measurements.
const targetClasses = new Map([
  [[0], "person", 0.4],
  [foodClasses, "food", 0.4],
  [[45], "dish", 0.58],
  [[67], "phone", 0.52],
  [[14, 15, 16, 17, 18, 19, 20, 21, 22, 23], "animal", 0.48],
  [[1, 2, 3, 4, 5, 6, 7, 8], "vehicle", 0.48],
  [[39, 40], "drink", 0.45], // bottle, wine glass
  [[41], "drink", 0.54], // cup
  [[58], "plant", 0.39], // potted plant
  [[77], "plush", 0.45], // teddy bear
  [[28, 74], "goods", 0.42], // suitcase and other bags, clock and watch
  [[25, 63], "goods", 0.56], // umbrella, laptop
  [[75], "goods", 0.62], // vase, which glasses and bags also resemble
].flatMap(([ids, kind, minimum]) => ids.map((id) => [id, { kind, minimum }])));
// A full bowl or platter has no class of its own. The model finds its toppings one by one, and takes the whole for
// a bowl and a dining table at once, with a trace of food.
const bowlClass = 45;
const tableClass = 60;
const wholeDish = { bowlAndTable: 0.45, food: 0.04, area: 0.2, clearFood: 0.6 };
// A lunch box or a long plate of sushi often lacks that trace. Food found on it, and an outline of the same place,
// tell it from a table.
const outlinedDish = { bowlAndTable: 0.4, area: 0.1, overlap: 0.6 };
// The model has no class for flowers and many small things, and takes them for food or an animal. The other scores
// at the same place tell them apart: real food also looks a little like a bowl or a sandwich, and a flower like a
// potted plant or an umbrella.
const lookalikes = {
  food: { like: [45, 48], unlike: [58, 25, 77], minimum: 2.3 },
  animal: { like: [], unlike: [58, 25], minimum: 5.6 },
};
const sampleCount = modelSize * modelSize;
const channels = new Float32Array(sampleCount * 3);
const slowestOutline = 1500;

ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.logLevel = "error";
const runtimeFolder = new URL("./vendor/onnxruntime/1.26.0/", import.meta.url).href;
ort.env.wasm.wasmPaths = runtimeFolder;
// The runtime is split by scripts/split_runtime.py, so that a browser that drops one part keeps the others.
const runtimeParts = [1, 2, 3].map((part) => `${runtimeFolder}ort-wasm-simd-threaded.${part}.bin`);

function normalize(pixels) {
  // NanoDet was trained on images read by OpenCV, so the channels go in as blue, green, red.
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

function sharedArea(a, b) {
  const width = Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left));
  const height = Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
  return width * height;
}

function overlap(a, b) {
  const intersection = sharedArea(a, b);
  return intersection / (a.width * a.height + b.width * b.height - intersection);
}

// Whether the scores of the row where a hit was found, from `offset`, speak for its kind.
function isConvincing(data, { offset, kind, confidence }) {
  const rule = lookalikes[kind];
  if (!rule) return true;
  const trace = (sum, label) => sum + Math.log(data[offset + label] + 0.01);
  const evidence = 3 * Math.log(confidence) + rule.like.reduce(trace, 0) - rule.unlike.reduce(trace, 0);
  return evidence >= rule.minimum;
}

function isMostlyOn(subject, place) {
  return sharedArea(subject, place) >= subject.width * subject.height * 0.6;
}

// Show a whole dish as one subject, in place of the food and tableware found on it.
function withWholeDish(subjects, dish) {
  if (!dish) return subjects;
  const onDish = subjects.filter((subject) => isMostlyOn(subject, dish));
  const parts = onDish.filter(({ kind }) => ["food", "dish"].includes(kind));
  // A cup on its saucer, or a bag on a table, looks like a dish too.
  if (!parts.length && onDish.some(({ kind }) => kind !== "person")) return subjects;
  // One food found clearly, such as a cake, is the subject itself.
  const foods = parts.filter(({ kind }) => kind === "food");
  if (foods.length === 1 && foods[0].confidence >= wholeDish.clearFood) return subjects;
  const confidence = Math.max(dish.confidence, ...parts.map((part) => part.confidence));
  return [{ ...dish, confidence }, ...subjects.filter((subject) => !parts.includes(subject))];
}

// Each row holds 80 class scores, then 8 distance bins for each side of the box.
// Rows cover the grid of every stride in turn, from the finest to the coarsest.
const rowSize = 112;
const grids = strides.map((stride) => Math.ceil(modelSize / stride));
const rowCount = grids.reduce((sum, grid) => sum + grid * grid, 0);

function readScores(output) {
  if (output.dims.at(-1) !== rowSize || output.dims.at(-2) !== rowCount) throw new Error("Unexpected NanoDet output");
  return output.data;
}

const clip = (value) => Math.max(0, Math.min(1, value));

// The box of one row as shares of the photo, or null when it is too small.
function readBox(data, offset, x, y, stride, content) {
  const box = offset + 80;
  const left = clip((x - distance(data, box, stride) - content.x) / content.width);
  const top = clip((y - distance(data, box + 8, stride) - content.y) / content.height);
  const width = clip((x + distance(data, box + 16, stride) - content.x) / content.width) - left;
  const height = clip((y + distance(data, box + 24, stride) - content.y) / content.height) - top;
  return width < 0.045 || height < 0.045 || width * height < 0.006 ? null : { left, top, width, height };
}

// `share` lowers the confidence each kind needs, to collect guesses for a closer look.
// With food chosen, whatever looks like food is taken for it.
// `servings` are places with food on them that may each be a whole dish, for the outline model to decide.
function decode(output, content, { findsFood = false, share = 1 } = {}) {
  const data = readScores(output);
  const hits = [];
  const servings = [];
  let dish = null;
  let dishScore = wholeDish.bowlAndTable;
  const isTrusted = (hit) => share < 1 || (findsFood && hit.kind === "food") || isConvincing(data, hit);

  let row = 0;
  for (const [level, grid] of grids.entries()) {
    const stride = strides[level];
    for (let point = 0; point < grid * grid; point += 1, row += 1) {
      const offset = row * rowSize;
      let confidence = 0;
      let id = -1;
      for (let label = 0; label < 80; label += 1) {
        if (data[offset + label] > confidence) {
          confidence = data[offset + label];
          id = label;
        }
      }
      const target = targetClasses.get(id);
      const isHit = target && confidence >= target.minimum * share;
      const bowl = data[offset + bowlClass];
      const table = data[offset + tableClass];
      const mayBeDish = bowl + table >= dishScore && foodClasses.some((label) => data[offset + label] >= wholeDish.food);
      const mayBeServing = bowl + table >= outlinedDish.bowlAndTable;
      if (!isHit && !mayBeDish && !mayBeServing) continue;

      const box = readBox(data, offset, (point % grid) * stride, Math.floor(point / grid) * stride, stride, content);
      if (!box) continue;
      if (isHit) hits.push({ ...box, offset, confidence, kind: target.kind });
      if (mayBeDish && box.width * box.height >= wholeDish.area) {
        dish = { ...box, offset, confidence: Math.max(bowl, table), kind: "food" };
        dishScore = bowl + table;
      }
      if (mayBeServing && box.width * box.height >= outlinedDish.area) {
        servings.push({ ...box, confidence: Math.max(bowl, table), score: bowl + table });
      }
    }
  }

  const picked = [];
  hits.sort((a, b) => b.confidence - a.confidence);
  for (const hit of hits) {
    if (picked.some((other) => other.kind === hit.kind && overlap(other, hit) > 0.5)) continue;
    picked.push(hit);
    if (picked.length === 12) break;
  }
  // Judge each subject only after its overlapping hits are gone, so that a weaker neighbor cannot take its place.
  const trusted = picked.filter(isTrusted);
  if (dish && !isTrusted(dish)) dish = null;
  const foods = trusted.filter(({ kind }) => kind === "food");
  return {
    subjects: withWholeDish(trusted, dish).map(({ offset, ...subject }) => subject),
    servings: dish ? [] : servings.filter((serving) => foods.some((food) => isMostlyOn(food, serving))),
  };
}

function decodeToys(output, content) {
  const data = readScores(output);
  const places = [];
  let row = 0;
  for (const [level, grid] of grids.entries()) {
    const stride = strides[level];
    for (let point = 0; point < grid * grid; point += 1, row += 1) {
      const offset = row * rowSize;
      const strength = strengthAt(data, offset);
      if (!strength) continue;
      const box = readBox(data, offset, (point % grid) * stride, Math.floor(point / grid) * stride, stride, content);
      if (box) places.push({ ...box, strength, offset });
    }
  }
  return rateToys(data, places);
}

let runtime;
let processing = false;
let faceModel = null;
let faceModelRequest = null;
let outlineModel = null;
let outlineModelRequest = null;
let outlineModelSettled = false;
let slowOutlines = 0;

async function fetchRuntime() {
  const parts = await Promise.all(runtimeParts.map(async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error("Runtime unavailable");
    return response.arrayBuffer();
  }));
  return new Blob(parts).arrayBuffer();
}

// Only pictures of people need the face model. It loads beside detection, which goes on without it if it fails.
function requestFaceModel() {
  faceModelRequest ??= createFaceModel(ort).then((model) => { faceModel = model; }, () => {});
  return faceModelRequest;
}

// The live camera goes on without the other models until they are ready. A saved photo is read once, so it waits.
async function findFaces(pixels, content, waits) {
  const request = requestFaceModel();
  if (waits) await request;
  try {
    return faceModel ? await faceModel.find(pixels, modelSize, content) : [];
  } catch {
    faceModel = null;
    return [];
  }
}

function requestOutlineModel() {
  outlineModelRequest ??= createOutlineModel(ort).then((model) => { outlineModel = model; }, () => {})
    .then(() => { outlineModelSettled = true; });
  return outlineModelRequest;
}

function isNeeded({ point, besides }, subjects) {
  return Boolean(point) || !subjects.some(({ kind }) => !besides || besides.includes(kind));
}

// On a phone that needs too long for this, go on with the detector and the manual marker.
async function timeOutline(look) {
  const startedAt = performance.now();
  const result = await look(outlineModel);
  slowOutlines = performance.now() - startedAt > slowestOutline ? slowOutlines + 1 : 0;
  if (slowOutlines === 3) outlineModel = null;
  return result;
}

// Undefined means that the model could not look, and null that nothing stands out.
async function runOutline(pixels, content, wanted, waits) {
  const request = requestOutlineModel();
  if (waits) await request;
  if (!outlineModel) return undefined;
  try {
    return await timeOutline((model) => model.find(pixels, modelSize, content, wanted));
  } catch {
    outlineModel = null;
    return undefined;
  }
}

// Compare one subject with its surroundings. Undefined means that the model is still loading, and null that it cannot run here.
async function compareSubject({ buffer, content, subject, waitsForModels }) {
  const request = requestOutlineModel();
  if (waitsForModels) await request;
  if (!outlineModel) return outlineModelSettled ? null : undefined;
  try {
    return await timeOutline((model) => model.compare(new Uint8ClampedArray(buffer), modelSize, content, subject));
  } catch {
    outlineModel = null;
    return null;
  }
}

async function findOutline(pixels, content, wanted, subjects, waits) {
  const outline = await runOutline(pixels, content, wanted, waits);
  if (!outline) return outline;
  const isPerson = !wanted.point && subjects.some((subject) => subject.kind === "person" && overlap(subject, outline) > 0.5);
  return isPerson ? null : outline;
}

// The outline follows the edge of a dish more closely than the detector, which only says that a dish may be there.
async function outlineDish(pixels, content, subjects, servings, waits) {
  const outline = await runOutline(pixels, content, { clear: true, fills: true }, waits);
  if (!outline) return subjects;
  const { left, top, width, height } = outline;
  const [serving] = servings.filter((place) => overlap(place, outline) >= outlinedDish.overlap)
    .sort((first, second) => second.score - first.score);
  const isLarge = width * height >= outlinedDish.area;
  return serving && isLarge
    ? withWholeDish(subjects, { left, top, width, height, confidence: serving.confidence, kind: "food" }) : subjects;
}

async function runDetector(pixels, read) {
  const input = normalize(pixels);
  let outputs;
  try {
    outputs = await runtime.run({ [runtime.inputNames[0]]: input });
    return read(outputs[runtime.outputNames[0]]);
  } finally {
    input.dispose();
    if (outputs) {
      for (const tensor of Object.values(outputs)) tensor.dispose();
    }
  }
}

function detect(pixels, content, { findsFood, findsGuesses }) {
  return runDetector(pixels, (output) => {
    const { subjects, servings } = decode(output, content, { findsFood });
    const guesses = findsGuesses && !subjects.length ? decode(output, content, { share: 0.5 }).subjects : [];
    return { subjects, servings, guesses };
  });
}

// Copy the pixels around a box and leave the rest black, as beside a narrow photo.
function withoutSurroundings(pixels, content, box) {
  const longest = Math.max(content.width, content.height);
  const side = Math.max(2.2 * Math.max(box.width * content.width, box.height * content.height), 0.3 * longest);
  const range = (start, size, share, length) => {
    const kept = Math.min(side, size);
    const from = Math.max(0, Math.min(size - kept, (share + length / 2) * size - kept / 2));
    return [Math.round(start + from), Math.round(start + from + kept)];
  };
  const [left, right] = range(content.x, content.width, box.left, box.width);
  const [top, bottom] = range(content.y, content.height, box.top, box.height);
  const result = new Uint8ClampedArray(pixels.length);
  for (let y = top; y < bottom; y += 1) {
    const row = y * modelSize;
    result.set(pixels.subarray((row + left) * 4, (row + right) * 4), (row + left) * 4);
  }
  return result;
}

async function findToys(pixels, content) {
  const rate = (picture) => runDetector(picture, (output) => decodeToys(output, content));
  const candidates = await rate(pixels);
  const toys = pickToys(candidates);
  if (toys.length) return toys.map(asSubject);
  const guesses = pickGuesses(candidates);
  const looks = [];
  for (const { box } of guesses) looks.push(await rate(withoutSurroundings(pixels, content, box)));
  return confirmGuesses(guesses, looks).map(asSubject);
}

self.addEventListener("message", async (event) => {
  if (event.data.type === "init") {
    if (runtime) return;
    try {
      ort.env.wasm.wasmBinary = await fetchRuntime();
      const url = new URL("./models/nanodet-plus-416.56eaa98f.onnx", import.meta.url).href;
      runtime = await ort.InferenceSession.create(url, { executionProviders: ["wasm"] });
      self.postMessage({ type: "ready" });
    } catch {
      self.postMessage({ type: "unavailable" });
    }
    return;
  }

  if (!["frame", "compare"].includes(event.data.type) || processing) return;
  processing = true;
  try {
    if (event.data.type === "compare") {
      self.postMessage({ type: "compared", sides: await compareSubject(event.data) });
      return;
    }
    const { buffer, content, findsFaces, findsFood, findsPlush, findsGuesses, outline: wanted, waitsForModels } = event.data;
    const pixels = new Uint8ClampedArray(buffer);
    let subjects = [];
    let guesses = [];
    if (runtime && !wanted?.point) {
      if (findsPlush) {
        subjects = await findToys(pixels, content);
      } else {
        let servings;
        ({ subjects, servings, guesses } = await detect(pixels, content, { findsFood, findsGuesses }));
        // With objects chosen, food is not the subject.
        if (servings.length && !wanted?.besides) {
          subjects = await outlineDish(pixels, content, subjects, servings, waitsForModels);
        }
      }
    }
    const faces = findsFaces && subjects.some(({ kind }) => kind === "person")
      ? await findFaces(pixels, content, waitsForModels) : [];
    const outline = wanted && isNeeded(wanted, subjects)
      ? await findOutline(pixels, content, wanted, subjects, waitsForModels) : undefined;
    self.postMessage({ type: "result", subjects, guesses, faces, outline });
  } catch {
    self.postMessage({ type: "unavailable" });
  } finally {
    processing = false;
  }
});

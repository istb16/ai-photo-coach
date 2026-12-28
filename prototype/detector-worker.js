import * as ort from "./vendor/onnxruntime/1.31.1/ort.wasm.min.mjs";
import { createBlurModel } from "./blur-model.js";
import { overlap } from "./boxes.js";
import { createFaceModel } from "./face-model.js";
import { createObjectModel, modelSize, withOutlinedDish } from "./object-model.js";
import { createOutlineModel } from "./outline-model.js";

// Answer the page's messages about one picture at a time, with the models that the picture needs.
const slowestOutline = 1500;

ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.logLevel = "error";
const runtimeFolder = new URL("./vendor/onnxruntime/1.31.1/", import.meta.url).href;
ort.env.wasm.wasmPaths = runtimeFolder;
// The runtime is split by scripts/split_runtime.py, so that a browser that drops one part keeps the others.
const runtimeParts = [1, 2, 3].map((part) => `${runtimeFolder}ort-wasm-simd-threaded.${part}.bin`);

let objectModel = null;
let processing = false;
const faces = optionalModel(createFaceModel);
const outlines = optionalModel(createOutlineModel);
const blurs = optionalModel(createBlurModel);
let slowOutlines = 0;

async function fetchRuntime() {
  const parts = await Promise.all(runtimeParts.map(async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error("Runtime unavailable");
    return response.arrayBuffer();
  }));
  return new Blob(parts).arrayBuffer();
}

// Only some pictures need these models. They load beside detection, which goes on without a model that fails.
function optionalModel(create) {
  let request = null;
  const holder = {
    model: null,
    settled: false,
    load() {
      request ??= create(ort).then((model) => { holder.model = model; }, () => {}).then(() => { holder.settled = true; });
      return request;
    },
  };
  return holder;
}

// The live camera goes on without the other models until they are ready. A saved photo is read once, so it waits.
async function findFaces(pixels, content, waits) {
  const request = faces.load();
  if (waits) await request;
  try {
    return faces.model ? await faces.model.find(pixels, modelSize, content) : [];
  } catch {
    faces.model = null;
    return [];
  }
}

function isNeeded({ point, besides }, subjects) {
  return Boolean(point) || !subjects.some(({ kind }) => !besides || besides.includes(kind));
}

// Undefined means that the model could not look, and null that nothing was found.
async function useOutlines(waits, look) {
  const request = outlines.load();
  if (waits) await request;
  if (!outlines.model) return undefined;
  try {
    const startedAt = performance.now();
    const result = await look(outlines.model);
    // On a phone that needs too long for this, go on with the detector and the manual marker.
    slowOutlines = performance.now() - startedAt > slowestOutline ? slowOutlines + 1 : 0;
    if (slowOutlines === 3) outlines.model = null;
    return result;
  } catch {
    outlines.model = null;
    return undefined;
  }
}

function runOutline(pixels, content, wanted, waits) {
  return useOutlines(waits, (model) => model.find(pixels, modelSize, content, wanted));
}

// Compare one subject with its surroundings. Undefined means that the model is still loading, and null that it cannot run here.
async function compareSubject({ buffer, content, subject, waitsForModels }) {
  const sides = await useOutlines(waitsForModels, (model) => model.compare(new Uint8ClampedArray(buffer), modelSize, content, subject));
  return sides ?? (outlines.settled && !outlines.model ? null : undefined);
}

// Null means that it cannot tell, or that the model cannot run here.
async function measureBlur({ luma, width, height }) {
  await blurs.load();
  return blurs.model ? blurs.model.measure(luma, width, height) : null;
}

async function findOutline(pixels, content, wanted, subjects, waits) {
  const outline = await runOutline(pixels, content, wanted, waits);
  if (!outline) return outline;
  const isPerson = !wanted.point && subjects.some((subject) => subject.kind === "person" && overlap(subject, outline) > 0.5);
  return isPerson ? null : outline;
}

async function findObjects(pixels, content, { findsFood, findsPlush, findsGuesses, outline: wanted, waitsForModels }) {
  if (!objectModel || wanted?.point) return { subjects: [], guesses: [] };
  if (findsPlush) return { subjects: await objectModel.findToys(pixels, content), guesses: [] };
  const { subjects, servings, guesses } = await objectModel.find(pixels, content, { findsFood, findsGuesses });
  // With objects chosen, food is not the subject.
  const outline = servings.length && !wanted?.besides
    ? await runOutline(pixels, content, { clear: true, fills: true }, waitsForModels) : null;
  return { subjects: outline ? withOutlinedDish(subjects, servings, outline) : subjects, guesses };
}

async function examine(message) {
  const { buffer, content, findsFaces, outline: wanted, waitsForModels } = message;
  const pixels = new Uint8ClampedArray(buffer);
  const { subjects, guesses } = await findObjects(pixels, content, message);
  const hasPeople = subjects.some(({ kind }) => kind === "person");
  return {
    subjects,
    guesses,
    faces: findsFaces && hasPeople ? await findFaces(pixels, content, waitsForModels) : [],
    outline: wanted && isNeeded(wanted, subjects) ? await findOutline(pixels, content, wanted, subjects, waitsForModels) : undefined,
  };
}

const answers = {
  frame: async (message) => ({ type: "result", ...await examine(message) }),
  compare: async (message) => ({ type: "compared", sides: await compareSubject(message) }),
  blur: async (message) => ({ type: "blur", blur: await measureBlur(message) }),
};

async function start() {
  if (objectModel) return;
  try {
    ort.env.wasm.wasmBinary = await fetchRuntime();
    objectModel = await createObjectModel(ort);
    self.postMessage({ type: "ready" });
  } catch {
    self.postMessage({ type: "unavailable" });
  }
}

self.addEventListener("message", async ({ data }) => {
  if (data.type === "init") {
    start();
    return;
  }
  if (!(data.type in answers) || processing) return;
  processing = true;
  try {
    self.postMessage(await answers[data.type](data));
  } catch {
    self.postMessage({ type: "unavailable" });
  } finally {
    processing = false;
  }
});

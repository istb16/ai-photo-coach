import * as threadedRuntime from "./vendor/onnxruntime/1.31.1/ort.wasm.min.isolated.mjs";
import { createBlurModel } from "./blur-model.js";
import { overlap } from "./boxes.js";
import { createFaceModel } from "./face-model.js";
import { createFacePointsModel } from "./face-points.js";
import { createObjectModel, modelSize, withOutlinedDish } from "./object-model.js";
import { createOutlineModel } from "./outline-model.js";
import { createPeopleModel } from "./people-model.js";
import { createTapModel } from "./tap-model.js";

// Answer the page's messages about one picture at a time, with the models that the picture needs.
const slowestOutline = 1500;

const runtimeFolder = new URL("./vendor/onnxruntime/1.31.1/", import.meta.url).href;
// The runtime is split by scripts/split_runtime.py, so that a browser that drops one part keeps the others.
const runtimeParts = [1, 2, 3].map((part) => `${runtimeFolder}ort-wasm-simd-threaded.${part}.bin`);

// Browsers share memory between threads only on a page that firebase.json isolates from other origins.
// Two threads take about half the time for 10 to 20% more work. More of them mostly add work, and with it heat.
const mostThreads = self.crossOriginIsolated ? Math.min(2, navigator.hardwareConcurrency || 1) : 1;

let ort = null;
let objectModel = null;
let processing = false;
const faces = optionalModel(createFaceModel);
const facePoints = optionalModel(createFacePointsModel);
const outlines = optionalModel(createOutlineModel);
const people = optionalModel(createPeopleModel);
const taps = optionalModel(createTapModel);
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
    use(model) {
      request = Promise.resolve();
      Object.assign(holder, { model, settled: true });
    },
  };
  return holder;
}

// The live camera goes on without the other models until they are ready. A saved photo is read once, so it waits.
async function findFaces(pixels, content, people, waits) {
  const request = faces.load();
  if (waits) await request;
  try {
    return faces.model ? await faces.model.find(pixels, modelSize, content, people) : [];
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
    // On a phone that needs too long for this, the camera goes on with the detector and the manual marker. A saved
    // photo can wait.
    slowOutlines = !waits && performance.now() - startedAt > slowestOutline ? slowOutlines + 1 : 0;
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

// Null means that the model cannot run here.
async function cutOut({ buffer, content }) {
  return await useOutlines(true, (model) => model.matte(new Uint8ClampedArray(buffer), modelSize, content)) ?? null;
}

async function findOutline(pixels, content, wanted, subjects, waits) {
  const outline = await runOutline(pixels, content, wanted, waits);
  if (!outline) return outline;
  const isPerson = !wanted.point && subjects.some((subject) => subject.kind === "person" && overlap(subject, outline) > 0.5);
  return isPerson ? null : outline;
}

// Null means that the model cannot run here, so that the outline has to do.
async function cutOutPeople({ buffer, content }) {
  await people.load();
  return people.model ? people.model(new Uint8ClampedArray(buffer), modelSize, content) : null;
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
  const seen = subjects.filter(({ kind }) => kind === "person");
  return {
    subjects,
    guesses,
    faces: findsFaces && seen.length ? await findFaces(pixels, content, seen, waitsForModels) : [],
    outline: wanted && isNeeded(wanted, subjects) ? await findOutline(pixels, content, wanted, subjects, waitsForModels) : undefined,
  };
}

// Correcting faces needs both models, so a model that cannot run here ends the request.
async function findFacesOnly({ buffer, content }) {
  await faces.load();
  return faces.model.findAnyWay(new Uint8ClampedArray(buffer), modelSize, content);
}

async function findFacePoints({ buffer }) {
  await facePoints.load();
  return facePoints.model(new Uint8ClampedArray(buffer));
}

// Tapping needs this model, so one that cannot run here ends the request.
async function cutOutAt({ buffer, point }) {
  await taps.load();
  return taps.model(new Uint8ClampedArray(buffer), point);
}

const answers = {
  frame: async (message) => ({ type: "result", ...await examine(message) }),
  compare: async (message) => ({ type: "compared", sides: await compareSubject(message) }),
  matte: async (message) => ({ type: "matte", matte: await cutOut(message) }),
  people: async (message) => ({ type: "people", matte: await cutOutPeople(message) }),
  tap: async (message) => ({ type: "tap", matte: await cutOutAt(message) }),
  faces: async (message) => ({ type: "faces", faces: await findFacesOnly(message) }),
  facePoints: async (message) => ({ type: "facePoints", ...await findFacePoints(message) }),
  blur: async (message) => ({ type: "blur", blur: await measureBlur(message) }),
};

// Correcting faces and tapping do without the large detection model. One model has to load here, since that starts the runtime.
async function prepare(runtime, wasmBinary, threads, only) {
  Object.assign(runtime.env.wasm, {
    numThreads: threads,
    proxy: false,
    wasmBinary,
    // The names with "isolated" say that the server sends the files with the headers that threads need. Older copies
    // without them may stay in browsers for a year.
    wasmPaths: { mjs: `${runtimeFolder}ort-wasm-simd-threaded.isolated.mjs` },
    // A thread that never starts would otherwise hold up detection for good.
    initTimeout: threads > 1 ? 10000 : 0,
  });
  runtime.env.logLevel = "error";
  if (only === "faces") faces.use(await createFaceModel(runtime));
  else if (only === "tap") taps.use(await createTapModel(runtime));
  else objectModel = await createObjectModel(runtime);
  ort = runtime;
  if (only === "faces") facePoints.load();
}

// A runtime that failed to start cannot start again, so going on without threads takes a second copy of it.
async function prepareWithoutThreads(wasmBinary, only) {
  await prepare(await import(`${runtimeFolder}ort.wasm.min.isolated.mjs?threads=1`), wasmBinary, 1, only);
}

async function start({ only }) {
  if (ort) return;
  try {
    const wasmBinary = await fetchRuntime();
    try {
      await prepare(threadedRuntime, wasmBinary, mostThreads, only);
    } catch (error) {
      if (mostThreads === 1) throw error;
      await prepareWithoutThreads(wasmBinary, only);
    }
    self.postMessage({ type: "ready" });
  } catch {
    self.postMessage({ type: "unavailable" });
  }
}

self.addEventListener("message", async ({ data }) => {
  if (data.type === "init") {
    start(data);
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

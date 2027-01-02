import { startRuntime } from "./onnx-runtime.js";
import { patchFill } from "./patch-fill.js";
import { copySharp, pieceFill } from "./piece-fill.js";
import { colorPhoto, shrinkToSquare } from "./photo-colors.js";
import { backgroundSize, createBackgroundModel, createColorModel, createScratchModel, createShadowModel } from "./repair-models.js";

// Find scratches, fill marked places and color photos, one request at a time. Each model loads when it is first needed.
let runtime = null;
const models = new Map();

async function model(create) {
  if (!models.has(create)) {
    if (runtime) models.set(create, await create(runtime));
    else runtime = await startRuntime(async (ort) => { models.set(create, await create(ort)); });
  }
  return models.get(create);
}

// A rough picture of the whole with the marked place filled.
async function roughPicture(pixels, marked, width, height) {
  const guess = await model(createBackgroundModel);
  // The average of each cell leaves out what is marked.
  const values = new Float32Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    if (marked[i]) continue;
    for (let c = 0; c < 3; c += 1) values[4 * i + c] = pixels[4 * i + c];
    values[4 * i + 3] = 1;
  }
  const small = shrinkToSquare(values, width, height, 4, backgroundSize);
  const count = backgroundSize ** 2;
  const colors = new Float32Array(count * 3);
  const hole = new Uint8Array(count);
  for (let i = 0; i < count; i += 1) {
    const known = small[4 * i + 3];
    hole[i] = known < 0.999 ? 1 : 0;
    for (let c = 0; c < 3; c += 1) colors[3 * i + c] = known ? small[4 * i + c] / known : 0;
  }
  return { side: backgroundSize, values: await guess(colors, hole) };
}

const answers = {
  async scratches({ buffer, width, height }) {
    return (await model(createScratchModel))(new Uint8Array(buffer), width, height);
  },
  async shadow({ buffer, marks }) {
    return (await model(createShadowModel))(new Uint8ClampedArray(buffer), new Uint8Array(marks));
  },
  // `guided` asks the model what may be behind. Scratches are narrow enough without it. `large` is a finer picture of the
  // same place, which is filled and returned instead.
  async fill({ buffer, marks, width, height, guided, large }) {
    const pixels = new Uint8ClampedArray(buffer);
    const marked = new Uint8Array(marks);
    if (!guided) return patchFill(pixels, marked, width, height) ? pixels : null;
    const pieces = pieceFill(pixels, marked, width, height, await roughPicture(pixels, marked, width, height));
    if (!pieces || !large) return pieces && pixels;
    const sharp = { ...large, pixels: new Uint8ClampedArray(large.buffer) };
    copySharp(sharp, { pixels, width, height }, marked, pieces);
    return sharp.pixels;
  },
  async colors({ buffer, width, height }) {
    return colorPhoto(new Uint8ClampedArray(buffer), width, height, await model(createColorModel));
  },
};

self.addEventListener("message", async ({ data }) => {
  try {
    const result = await answers[data.type](data);
    self.postMessage({ type: "done", buffer: result?.buffer ?? null }, result ? [result.buffer] : []);
  } catch {
    self.postMessage({ type: "failed" });
  }
});

import { loadModel, onlyOutput } from "./model-session.js";

// The models for old photos and for taking things out. scripts/photo_repair trains them and writes their files.

// How likely each pixel is part of a scratch, a crease or a chip, from 0 to 255.
export async function createScratchModel(ort) {
  const run = await loadModel(ort, "scratches-1.dded92cb.onnx");

  // `gray` has one byte a pixel, and both sides are multiples of 16.
  return function find(gray, width, height) {
    const input = new ort.Tensor("float32", Float32Array.from(gray, (value) => value / 127.5 - 1), [1, 1, height, width]);
    return run(input, (outputs) => Uint8ClampedArray.from(onlyOutput(outputs).data, (value) => value * 255));
  };
}

// The colors that parts of a gray picture may have, as a and b of Lab.
export const colorInput = 192;
export const colorCells = 48;

export async function createColorModel(ort) {
  const run = await loadModel(ort, "colors-1.7675d482.onnx", "colors-2.4a5d0e8b.onnx", "colors-3.7d656b46.onnx", "colors-4.92ebd336.onnx");

  return function guess(gray) {
    // Old photos have often lost their black and white.
    const sorted = Float32Array.from(gray).sort();
    const low = sorted[Math.floor(sorted.length * 0.01)];
    const span = Math.max(60, sorted[Math.floor(sorted.length * 0.99)] - low);
    const spread = Float32Array.from(gray, (value) => Math.max(0, Math.min(1, (value - low) / span)) * 1.8 - 0.9);
    return run(new ort.Tensor("float32", spread, [1, 1, colorInput, colorInput]), (outputs) => {
      const { data } = onlyOutput(outputs);
      return [data.slice(0, colorCells ** 2), data.slice(colorCells ** 2)];
    });
  };
}

// Where the shadow or the reflection of the marked thing lies.
const shadowSize = 128;

export async function createShadowModel(ort) {
  const run = await loadModel(ort, "shadows-1.917af601.onnx");
  const count = shadowSize ** 2;

  // `pixels` are red, green, blue and opacity, and `marks` is 1 on the thing. The result is 1 where the shadow is.
  return function find(pixels, marks) {
    const input = new Float32Array(count * 4);
    for (let i = 0; i < count; i += 1) {
      for (let channel = 0; channel < 3; channel += 1) input[channel * count + i] = pixels[4 * i + channel] / 255;
      input[3 * count + i] = marks[i];
    }
    return run(new ort.Tensor("float32", input, [1, 4, shadowSize, shadowSize]), (outputs) => connected(onlyOutput(outputs).data, marks));
  };
}

// The likely places that lie near the marked ones or near each other, and their soft edges. Others belong to something else.
function connected(chances, marks) {
  const result = new Uint8Array(marks.length);
  const visit = (i, reach, act) => {
    const [x, y] = [i % shadowSize, Math.floor(i / shadowSize)];
    for (let row = Math.max(0, y - reach); row <= Math.min(shadowSize - 1, y + reach); row += 1) {
      for (let column = Math.max(0, x - reach); column <= Math.min(shadowSize - 1, x + reach); column += 1) act(row * shadowSize + column);
    }
  };
  const seen = Uint8Array.from(marks);
  const waiting = [...seen.keys()].filter((i) => seen[i]);
  while (waiting.length) {
    visit(waiting.pop(), 10, (i) => {
      if (seen[i] || chances[i] < 0.35) return;
      seen[i] = 1;
      waiting.push(i);
      visit(i, 1, (near) => { if (!marks[near]) result[near] = 1; });
    });
  }
  return result;
}

// A rough picture of what may be behind the marked place.
export const backgroundSize = 128;

export async function createBackgroundModel(ort) {
  const run = await loadModel(ort, "background-1.22f186e6.onnx", "background-2.dc0594cf.onnx");
  const count = backgroundSize ** 2;

  // `colors` are red, green and blue for each place, from 0 to 255, and `hole` is 1 where something has to go.
  return function guess(colors, hole) {
    const input = new Float32Array(count * 4);
    for (let i = 0; i < count; i += 1) {
      for (let channel = 0; channel < 3; channel += 1) input[channel * count + i] = hole[i] ? 0 : colors[3 * i + channel] / 255;
      input[3 * count + i] = hole[i];
    }
    return run(new ort.Tensor("float32", input, [1, 4, backgroundSize, backgroundSize]), (outputs) => {
      const { data } = onlyOutput(outputs);
      const rough = new Float32Array(count * 3);
      for (let i = 0; i < count; i += 1) {
        for (let channel = 0; channel < 3; channel += 1) rough[3 * i + channel] = hole[i] ? data[channel * count + i] * 255 : colors[3 * i + channel];
      }
      return rough;
    });
  };
}

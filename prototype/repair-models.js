import { loadModel, onlyOutput } from "./model-session.js";

// The three models for old photos and for taking things out. scripts/photo_repair trains them and writes their files.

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

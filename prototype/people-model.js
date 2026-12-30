import { loadModel, onlyOutput } from "./model-session.js";

// Tell people from everything around them, clothes and hair included. Nothing here identifies a person.
const size = 256;
const count = size * size;
const cells = 160;

// Read one area of the square frame between its pixels, since it is often smaller than the model's picture.
function readArea(ort, pixels, frameSize, area) {
  const channels = new Float32Array(count * 3);
  for (let y = 0, i = 0; y < size; y += 1) {
    const down = Math.min(area.y + area.height - 1, Math.max(area.y, area.y + (y + 0.5) * area.height / size - 0.5));
    const top = Math.floor(down);
    const below = Math.min(area.y + area.height - 1, top + 1);
    for (let x = 0; x < size; x += 1, i += 1) {
      const across = Math.min(area.x + area.width - 1, Math.max(area.x, area.x + (x + 0.5) * area.width / size - 0.5));
      const left = Math.floor(across);
      const right = Math.min(area.x + area.width - 1, left + 1);
      const at = (channel) => {
        const value = (row, column) => pixels[(row * frameSize + column) * 4 + channel];
        const upper = value(top, left) + (value(top, right) - value(top, left)) * (across - left);
        const lower = value(below, left) + (value(below, right) - value(below, left)) * (across - left);
        return (upper + (lower - upper) * (down - top)) / 255;
      };
      for (let channel = 0; channel < 3; channel += 1) channels[channel * count + i] = at(channel);
    }
  }
  return new ort.Tensor("float32", channels, [1, 3, size, size]);
}

export async function createPeopleModel(ort) {
  const run = await loadModel(ort, "people.f219c24c.onnx");

  // How much each part of the area belongs to a person, from 0 to 255, as a square of 160 cells a side like the outline model's.
  return function matte(pixels, frameSize, content) {
    return run(readArea(ort, pixels, frameSize, content), (outputs) => {
      const { data } = onlyOutput(outputs);
      return Uint8ClampedArray.from({ length: cells * cells }, (_, i) => {
        const x = Math.floor((i % cells + 0.5) * size / cells);
        const y = Math.floor((Math.floor(i / cells) + 0.5) * size / cells);
        return 255 * data[y * size + x];
      });
    });
  };
}

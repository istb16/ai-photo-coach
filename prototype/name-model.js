import { loadModel } from "./model-session.js";

// Look closer at each place that the detector found, to name it. scripts/train_name_model.py trained the model on the
// same photos as the detector.
const size = 128;
// How much around a box to show, as a share of it.
const margin = 0.12;
// The kinds that the model returns a likelihood for, in its order.
export const namedKinds = ["person", "food", "dish", "phone", "animal", "vehicle", "drink", "plant", "plush", "goods"];

// Stretch one part of the square frame to the model's size, and leave black what lies beyond the frame.
function copyPart(pixels, frameSize, { left, top, width, height }, channels, first) {
  const count = size * size;
  for (let y = 0; y < size; y += 1) {
    const fromY = top + y * height / size;
    const row = Math.floor(fromY);
    const down = fromY - row;
    for (let x = 0; x < size; x += 1) {
      const fromX = left + x * width / size;
      const column = Math.floor(fromX);
      const across = fromX - column;
      for (let corner = 0; corner < 4; corner += 1) {
        const cornerX = column + corner % 2;
        const cornerY = row + Math.floor(corner / 2);
        if (cornerX < 0 || cornerY < 0 || cornerX >= frameSize || cornerY >= frameSize) continue;
        const share = (corner % 2 ? across : 1 - across) * (corner > 1 ? down : 1 - down);
        // The channels go in as blue, green, red.
        for (let channel = 0; channel < 3; channel += 1) {
          channels[first + count * channel + y * size + x] += share * pixels[(cornerY * frameSize + cornerX) * 4 + 2 - channel];
        }
      }
    }
  }
}

// Returns a function that rates the kinds of every box, given as shares of the content of the frame.
export async function createNameModel(ort) {
  const run = await loadModel(ort, "names.bb6712ca.onnx");

  return async function rateNames(pixels, frameSize, content, boxes) {
    if (!boxes.length) return [];
    const values = size * size * 3;
    const channels = new Float32Array(values * boxes.length);
    for (const [index, box] of boxes.entries()) {
      const width = box.width * content.width;
      const height = box.height * content.height;
      copyPart(pixels, frameSize, {
        left: content.x + box.left * content.width - margin * width,
        top: content.y + box.top * content.height - margin * height,
        width: width * (1 + 2 * margin),
        height: height * (1 + 2 * margin),
      }, channels, index * values);
    }
    for (let i = 0; i < channels.length; i += 1) channels[i] = (channels[i] - 116) / 57.6;
    return run(new ort.Tensor("float32", channels, [boxes.length, 3, size, size]), ({ kinds }) =>
      boxes.map((_, index) => Array.from(kinds.data.subarray(index * namedKinds.length, (index + 1) * namedKinds.length))));
  };
}

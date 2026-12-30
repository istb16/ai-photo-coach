import { loadModel, onlyOutput } from "./model-session.js";

// Cut out the one person or thing at a point of the picture, without naming it. Nothing here identifies a person.
export const tapSize = 512;
const count = tapSize * tapSize;

export async function createTapModel(ort) {
  const run = await loadModel(ort, "tap.ec755d5b.onnx");

  // `pixels` fill the whole square, and `point` is given as shares of it. Returns how much each pixel belongs to
  // what is there, from 0 to 255.
  return function matte(pixels, { x, y }) {
    const channels = new Float32Array(count * 4);
    for (let i = 0; i < count; i += 1) {
      for (let channel = 0; channel < 3; channel += 1) channels[channel * count + i] = pixels[i * 4 + channel] / 255;
    }
    // The fourth channel marks the point with a small dot.
    const [column, row] = [x, y].map((share) => Math.max(1, Math.min(tapSize - 2, Math.floor(share * tapSize))));
    for (let down = -1; down <= 1; down += 1) {
      for (let across = -1; across <= 1; across += 1) channels[3 * count + (row + down) * tapSize + column + across] = 1;
    }
    return run(new ort.Tensor("float32", channels, [1, 4, tapSize, tapSize]),
      (outputs) => Uint8ClampedArray.from(onlyOutput(outputs).data, (value) => value * 255));
  };
}

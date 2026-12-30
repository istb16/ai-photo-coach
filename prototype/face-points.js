import { loadModel } from "./model-session.js";

// Find 478 points on one upright face, such as the outline, the eyes and the irises. Nothing here identifies a person.
export const faceSize = 256;

export async function createFacePointsModel(ort) {
  const run = await loadModel(ort, "face-points.a4efef24.onnx");

  // Positions are shares of the square picture. The score is above 0 when this is more likely a face than not.
  return function find(pixels) {
    const count = faceSize * faceSize;
    const channels = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      for (let channel = 0; channel < 3; channel += 1) channels[channel * count + i] = pixels[i * 4 + channel] / 255;
    }
    return run(new ort.Tensor("float32", channels, [1, 3, faceSize, faceSize]), ({ points: { data }, score }) => ({
      score: score.data[0],
      points: Array.from({ length: data.length / 3 }, (_, i) => ({ x: data[i * 3] / faceSize, y: data[i * 3 + 1] / faceSize })),
    }));
  };
}

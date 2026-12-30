import { overlap } from "./boxes.js";
import { loadModel } from "./model-session.js";

// Locate faces with four points each: both eyes, the nose and the mouth. Nothing here identifies a person.
const minimumConfidence = 0.45;
const mostFaces = 12;
const stride = 4;
// The model knows faces up to about half of its picture, so large ones are found in a small copy and small ones in the frame itself.
const shrinks = [3.25, 1];
// The model frames a face from the brows to the chin. The suggestions count from the hairline, and without the ears.
const frame = { width: 0.89, height: 1.16, rise: 0.04 };

// Read the photo area as RGB from -1 to 1, averaging the pixels that fall together. The model needs sides that are multiples of 32.
function readPixels(ort, pixels, size, content, shrink) {
  const [across, down] = [content.width, content.height].map((side) => Math.max(1, Math.round(side / shrink)));
  const [width, height] = [across, down].map((side) => Math.ceil(side / 32) * 32);
  const count = width * height;
  const channels = new Float32Array(count * 3).fill(-1);
  for (let y = 0; y < down; y += 1) {
    const top = Math.floor(content.y + y * content.height / down);
    const bottom = Math.min(size, Math.max(top + 1, Math.floor(content.y + (y + 1) * content.height / down)));
    for (let x = 0; x < across; x += 1) {
      const left = Math.floor(content.x + x * content.width / across);
      const right = Math.min(size, Math.max(left + 1, Math.floor(content.x + (x + 1) * content.width / across)));
      const scale = 127.5 * (bottom - top) * (right - left);
      for (let channel = 0; channel < 3; channel += 1) {
        let sum = 0;
        for (let row = top; row < bottom; row += 1) {
          for (let column = left; column < right; column += 1) sum += pixels[(row * size + column) * 4 + channel];
        }
        channels[count * channel + y * width + x] = sum / scale - 1;
      }
    }
  }
  return { input: new ort.Tensor("float32", channels, [1, 3, height, width]), across, down };
}

// Positions are returned as shares of the photo area.
function decode({ scores, places }, across, down) {
  const [, , rows, columns] = scores.dims;
  const count = rows * columns;
  const values = places.data;
  const hits = [];
  for (let cell = 0; cell < count; cell += 1) {
    const confidence = 1 / (1 + Math.exp(-scores.data[cell]));
    if (confidence < minimumConfidence) continue;
    const centerX = (cell % columns + 0.5) * stride;
    const centerY = (Math.floor(cell / columns) + 0.5) * stride;
    const pointAt = (index) => ({
      x: (centerX + values[count * index + cell]) / across,
      y: (centerY + values[count * (index + 1) + cell]) / down,
    });
    const middle = pointAt(0);
    const width = values[count * 2 + cell] / across;
    const height = values[count * 3 + cell] / down;
    hits.push({
      left: middle.x - width * frame.width / 2,
      top: middle.y - height * (frame.rise + frame.height / 2),
      width: width * frame.width,
      height: height * frame.height,
      confidence,
      points: [4, 6, 8, 10].map(pointAt),
    });
  }
  return hits;
}

function pickFaces(hits) {
  const picked = [];
  hits.sort((a, b) => b.confidence - a.confidence);
  for (const hit of hits) {
    if (picked.some((other) => overlap(other, hit) > 0.3)) continue;
    picked.push(hit);
    if (picked.length === mostFaces) break;
  }
  return picked;
}

// Compare the middle of the face, away from hair and background, with everything outside its surroundings.
function faceLight(pixels, size, content, face) {
  const inside = { sum: 0, count: 0 };
  const outside = { sum: 0, count: 0 };
  for (let y = Math.ceil(content.y); y < content.y + content.height; y += 2) {
    for (let x = Math.ceil(content.x); x < content.x + content.width; x += 2) {
      const across = Math.abs(x - face.left - face.width / 2) / face.width;
      const along = Math.abs(y - face.top - face.height / 2) / face.height;
      const area = across < 0.3 && along < 0.3 ? inside : across > 0.8 || along > 0.8 ? outside : null;
      if (!area) continue;
      const i = (y * size + x) * 4;
      area.sum += 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
      area.count += 1;
    }
  }
  if (!inside.count || !outside.count) return null;
  return { face: inside.sum / inside.count, around: outside.sum / outside.count };
}

export async function createFaceModel(ort) {
  const run = await loadModel(ort, "faces.74756f64.onnx");

  async function find(pixels, size, content) {
    const hits = [];
    for (const shrink of shrinks) {
      const { input, across, down } = readPixels(ort, pixels, size, content, shrink);
      hits.push(...await run(input, (outputs) => decode(outputs, across, down)));
    }
    return pickFaces(hits).map((face) => ({ ...face, light: faceLight(pixels, size, content, {
      left: content.x + face.left * content.width,
      top: content.y + face.top * content.height,
      width: face.width * content.width,
      height: face.height * content.height,
    }) }));
  }

  return { find };
}

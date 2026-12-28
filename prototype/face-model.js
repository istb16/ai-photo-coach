// Locate faces with five points each: both eyes, the nose and both mouth corners. Nothing here identifies a person.
const strides = [8, 16, 32];
const minimumConfidence = 0.7;
const mostFaces = 12;

// YuNet reads plain BGR values, without normalization.
function readPixels(ort, pixels, size) {
  const count = size * size;
  const channels = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    channels[i] = pixels[i * 4 + 2];
    channels[count + i] = pixels[i * 4 + 1];
    channels[count * 2 + i] = pixels[i * 4];
  }
  return new ort.Tensor("float32", channels, [1, 3, size, size]);
}

function overlap(a, b) {
  const width = Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left));
  const height = Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
  return width * height / (a.width * a.height + b.width * b.height - width * height);
}

function decode(outputs, size) {
  const hits = [];
  for (const stride of strides) {
    const [scores, objects, boxes, points] = ["cls", "obj", "bbox", "kps"].map((name) => outputs[`${name}_${stride}`].data);
    const grid = size / stride;
    for (let cell = 0; cell < grid * grid; cell += 1) {
      const confidence = Math.sqrt(scores[cell] * objects[cell]);
      if (confidence < minimumConfidence) continue;
      const column = cell % grid;
      const row = Math.floor(cell / grid);
      const width = Math.exp(boxes[cell * 4 + 2]) * stride;
      const height = Math.exp(boxes[cell * 4 + 3]) * stride;
      hits.push({
        left: (column + boxes[cell * 4]) * stride - width / 2,
        top: (row + boxes[cell * 4 + 1]) * stride - height / 2,
        width,
        height,
        confidence,
        points: Array.from({ length: 5 }, (_, index) => ({
          x: (column + points[cell * 10 + index * 2]) * stride,
          y: (row + points[cell * 10 + index * 2 + 1]) * stride,
        })),
      });
    }
  }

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
  const url = new URL("./models/yunet-2026may.ebafce4e.onnx", import.meta.url).href;
  const runtime = await ort.InferenceSession.create(url, { executionProviders: ["wasm"] });

  // Positions are returned as shares of the photo area inside the square frame.
  async function find(pixels, size, content) {
    const input = readPixels(ort, pixels, size);
    let outputs;
    try {
      outputs = await runtime.run({ input });
      return decode(outputs, size).map((face) => ({
        left: (face.left - content.x) / content.width,
        top: (face.top - content.y) / content.height,
        width: face.width / content.width,
        height: face.height / content.height,
        confidence: face.confidence,
        points: face.points.map(({ x, y }) => ({
          x: (x - content.x) / content.width,
          y: (y - content.y) / content.height,
        })),
        light: faceLight(pixels, size, content, face),
      }));
    } finally {
      input.dispose();
      if (outputs) {
        for (const tensor of Object.values(outputs)) tensor.dispose();
      }
    }
  }

  return { find };
}

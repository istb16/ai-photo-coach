import { createNetwork, openGPU } from "./gpu-network.js";

// Make one photo cleaner or finer on the GPU, tile by tile, and report how far it is. The page ends the worker.
const chain = (from, wide, to, count) => [[from, wide, true], ...Array(count - 2).fill([wide, wide, true]), [wide, to, false]];
const networks = {
  // `edge` is how much of a tile is only there to be looked at, in pixels of the photo on each side.
  clean: { file: "ffdnet-color.43bb5034.bin", layers: chain(16, 96, 12, 12), edge: 16, share: 2 },
  finer: { file: "realesr-general-x4v3.389516ae.bin", layers: chain(4, 64, 48, 34), edge: 24, share: 1 },
};
// Larger tiles waste less on their edges, but hold up the screen for longer.
const smallestGrid = 96;
const largestGrid = 352;

async function readWeights(file) {
  const response = await fetch(new URL(`./models/${file}`, import.meta.url));
  if (!response.ok) throw new Error("Model unavailable");
  return new Uint16Array(await response.arrayBuffer());
}

// The size of tile that covers this photo with the least work.
function bestGrid(width, height, { edge, share }) {
  let best = null;
  for (let size = smallestGrid; size <= largestGrid; size += 16) {
    const kept = size * share - 2 * edge;
    const work = Math.ceil(width / kept) * Math.ceil(height / kept) * size * size;
    if (!best || work < best.work) best = { size, work };
  }
  return best.size;
}

// How much neighboring pixels differ in the calm parts of a photo, from 0 to 255.
function measureNoise(pixels, width, height) {
  const luma = new Float32Array(width * height);
  for (let i = 0; i < luma.length; i += 1) luma[i] = 0.299 * pixels[4 * i] + 0.587 * pixels[4 * i + 1] + 0.114 * pixels[4 * i + 2];
  const found = [];
  const block = 16;
  for (let top = 1; top + block < height; top += block) {
    for (let left = 1; left + block < width; left += block) {
      let sum = 0;
      let light = 0;
      for (let y = top; y < top + block; y += 1) {
        for (let x = left, i = y * width + left; x < left + block; x += 1, i += 1) {
          light += luma[i];
          sum += Math.abs(luma[i - width - 1] + luma[i - width + 1] + luma[i + width - 1] + luma[i + width + 1]
            - 2 * (luma[i - 1] + luma[i + 1] + luma[i - width] + luma[i + width]) + 4 * luma[i]);
        }
      }
      light /= block * block;
      if (light > 12 && light < 240) found.push(sum / (block * block) / 6 * Math.sqrt(Math.PI / 2));
    }
  }
  return found.sort((a, b) => a - b)[Math.floor(found.length * 0.2)] ?? 0;
}

// Copy a square of the photo. Past the edges of the photo, its last pixels repeat.
function readTile(photo, width, height, left, top, side) {
  const tile = new Uint32Array(side * side);
  const before = Math.min(side, Math.max(0, -left));
  const inside = Math.min(side, width - left);
  for (let y = 0; y < side; y += 1) {
    const row = Math.min(height - 1, Math.max(0, top + y)) * width;
    const at = y * side;
    tile.set(photo.subarray(row + left + before, row + left + inside), at + before);
    tile.fill(photo[row], at, at + before);
    tile.fill(photo[row + width - 1], at + inside, at + side);
  }
  return tile;
}

async function improve({ kind, buffer, width, height, finer }) {
  const settings = networks[kind];
  const gpu = await openGPU();
  if (!gpu) return { type: "unsupported" };
  const { device } = gpu;
  const fail = () => self.postMessage({ type: "failed" });
  device.addEventListener("uncapturederror", fail);
  device.lost.then(fail);
  const network = await createNetwork(gpu, {
    weights: await readWeights(settings.file), layers: settings.layers, end: kind, size: bestGrid(width, height, settings), finer,
  });
  const photo = new Uint32Array(buffer);
  const level = kind === "clean" ? Math.min(75, 1.5 * measureNoise(new Uint8ClampedArray(buffer), width, height) + 3) / 255 : 0;
  const result = new Uint32Array(width * height * finer * finer);
  const { edge } = settings;
  const { across, outAcross } = network;
  const kept = across - 2 * edge;
  const total = Math.ceil(width / kept) * Math.ceil(height / kept);
  let done = 0;
  for (let top = 0; top < height; top += kept) {
    for (let left = 0; left < width; left += kept) {
      const tile = new Uint32Array((await network.run(readTile(photo, width, height, left - edge, top - edge, across), level)).buffer);
      const columns = Math.min(kept, width - left) * finer;
      const rows = Math.min(kept, height - top) * finer;
      for (let y = 0; y < rows; y += 1) {
        const from = (edge * finer + y) * outAcross + edge * finer;
        result.set(tile.subarray(from, from + columns), (top * finer + y) * width * finer + left * finer);
      }
      done += 1;
      self.postMessage({ type: "progress", share: done / total });
    }
  }
  // The networks know nothing of transparency.
  const seen = new Uint8Array(buffer);
  const drawn = new Uint8Array(result.buffer);
  for (let y = 0, i = 3; y < height * finer; y += 1) {
    const row = Math.floor(y / finer) * width;
    for (let x = 0; x < width * finer; x += 1, i += 4) drawn[i] = seen[4 * (row + Math.floor(x / finer)) + 3];
  }
  return { type: "done", buffer: result.buffer };
}

self.addEventListener("message", async ({ data }) => {
  try {
    const answer = await improve(data);
    self.postMessage(answer, answer.buffer ? [answer.buffer] : []);
  } catch {
    self.postMessage({ type: "failed" });
  }
});

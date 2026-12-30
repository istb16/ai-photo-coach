import { loadModel, onlyOutput } from "./model-session.js";
import { compareSides } from "./outline-comparison.js";

// Outline whatever stands out in the picture, without naming it. This finds subjects the detector has no class for.
const size = 160;
const gridSize = 80;
const cells = gridSize * gridSize;
const means = [0.485, 0.456, 0.406];
const deviations = [0.229, 0.224, 0.225];
// The limits come from the measurements in docs/verification/live-composition.md.
const smallestShare = 0.01;
const largestShare = 0.8;
const largestRival = 0.5;
// How much around a subject to compare it with, as a share of its frame.
const surroundings = 0.4;

// Shrink one area of the square frame to the model's size, averaging the pixels that fall together.
function shrinkArea(pixels, frameSize, area) {
  const count = size * size;
  const channels = new Float32Array(count * 3);
  for (let y = 0; y < size; y += 1) {
    const top = Math.floor(area.y + y * area.height / size);
    const bottom = Math.max(top + 1, Math.floor(area.y + (y + 1) * area.height / size));
    for (let x = 0; x < size; x += 1) {
      const left = Math.floor(area.x + x * area.width / size);
      const right = Math.max(left + 1, Math.floor(area.x + (x + 1) * area.width / size));
      let red = 0;
      let green = 0;
      let blue = 0;
      for (let row = top; row < bottom; row += 1) {
        for (let column = left; column < right; column += 1) {
          const from = (row * frameSize + column) * 4;
          red += pixels[from];
          green += pixels[from + 1];
          blue += pixels[from + 2];
        }
      }
      const total = (bottom - top) * (right - left);
      const to = y * size + x;
      channels[to] = red / total;
      channels[count + to] = green / total;
      channels[2 * count + to] = blue / total;
    }
  }
  return channels;
}

function modelInput(ort, colors) {
  const count = size * size;
  const channels = new Float32Array(colors.length);
  const brightest = colors.reduce((most, value) => Math.max(most, value), 1);
  for (let i = 0; i < channels.length; i += 1) {
    const channel = Math.floor(i / count);
    channels[i] = (colors[i] / brightest - means[channel]) / deviations[channel];
  }
  return new ort.Tensor("float32", channels, [1, 3, size, size]);
}

// Average the result over a coarser grid. Each value says how much the cell belongs to a subject.
function shrink(values) {
  const grid = new Float32Array(cells);
  const step = size / gridSize;
  for (let i = 0; i < values.length; i += 1) {
    const x = Math.floor((i % size) / step);
    const y = Math.floor(Math.floor(i / size) / step);
    grid[y * gridSize + x] += values[i] / (step * step);
  }
  return grid;
}

// Connected areas, the largest first.
function findRegions(grid) {
  const open = Uint8Array.from(grid, (value) => Number(value > 0.5));
  const regions = [];
  for (let start = 0; start < cells; start += 1) {
    if (!open[start]) continue;
    open[start] = 0;
    const region = [start];
    for (const cell of region) {
      const x = cell % gridSize;
      const neighbors = [x > 0 && cell - 1, x < gridSize - 1 && cell + 1, cell - gridSize, cell + gridSize];
      for (const neighbor of neighbors) {
        if (neighbor === false || !open[neighbor]) continue;
        open[neighbor] = 0;
        region.push(neighbor);
      }
    }
    regions.push(region);
  }
  return regions.sort((first, second) => second.length - first.length);
}

const position = (cell) => ({ x: (cell % gridSize + 0.5) / gridSize, y: (Math.floor(cell / gridSize) + 0.5) / gridSize });
const gap = (cell, { x, y }) => Math.hypot(position(cell).x - x, position(cell).y - y);
const closest = (region, point) => region.reduce((best, cell) => gap(cell, point) < gap(best, point) ? cell : best);

function describe(region) {
  const columns = region.map((cell) => cell % gridSize);
  const rows = region.map((cell) => Math.floor(cell / gridSize));
  const left = Math.min(...columns) / gridSize;
  const top = Math.min(...rows) / gridSize;
  const average = (values) => values.reduce((sum, value) => sum + value + 0.5, 0) / values.length / gridSize;
  return {
    left,
    top,
    width: (Math.max(...columns) + 1) / gridSize - left,
    height: (Math.max(...rows) + 1) / gridSize - top,
    // A point on the subject itself, near its middle, to find the same subject in the next frame.
    point: position(closest(region, { x: average(columns), y: average(rows) })),
  };
}

// The one subject that stands out, or null when several do or its outline is unclear.
function mainRegion(grid, largestBlur, largest) {
  const [main, rival] = findRegions(grid);
  if (!main || main.length < smallestShare * cells || main.length > largest * cells) return null;
  if (rival && rival.length >= main.length * largestRival) return null;
  const blurred = grid.reduce((count, value) => count + Number(value > 0.15 && value < 0.85), 0);
  return blurred < main.length * largestBlur ? main : null;
}

function regionAt(grid, point) {
  const near = findRegions(grid)
    .filter((region) => region.length >= 0.004 * cells)
    .map((region) => ({ region, distance: gap(closest(region, point), point) }))
    .sort((first, second) => first.distance - second.distance)[0];
  return near?.distance < 0.05 ? near.region : null;
}

export async function createOutlineModel(ort) {
  const runModel = await loadModel(ort, "u2netp-160.919dd292.onnx");
  const outline = (colors) => runModel(modelInput(ort, colors), (outputs) => shrink(onlyOutput(outputs).data));
  const run = (pixels, frameSize, area) => outline(shrinkArea(pixels, frameSize, area));

  // Look at the whole picture, then more closely around the chosen point when nothing stands out there.
  async function findAt(pixels, frameSize, content, point) {
    const whole = regionAt(await run(pixels, frameSize, content), point);
    if (whole) return describe(whole);
    const left = Math.max(0, Math.min(0.5, point.x - 0.25));
    const top = Math.max(0, Math.min(0.5, point.y - 0.25));
    const area = {
      x: content.x + left * content.width, y: content.y + top * content.height,
      width: content.width / 2, height: content.height / 2,
    };
    const region = regionAt(await run(pixels, frameSize, area), { x: (point.x - left) * 2, y: (point.y - top) * 2 });
    if (!region) return null;
    const found = describe(region);
    // An outline that ends where the closer view ends is cut off, unless the photo ends there too.
    const cutOff = (found.left === 0 && left > 0) || (found.top === 0 && top > 0)
      || (found.left + found.width === 1 && left < 0.5) || (found.top + found.height === 1 && top < 0.5);
    if (cutOff) return null;
    return {
      left: left + found.left / 2, top: top + found.top / 2, width: found.width / 2, height: found.height / 2,
      point: { x: left + found.point.x / 2, y: top + found.point.y / 2 },
    };
  }

  // Positions are returned as shares of the photo area inside the square frame.
  // `fills` accepts a subject that fills the picture, for a caller that already knows that one is there.
  async function find(pixels, frameSize, content, { point, clear, fills }) {
    if (point) return findAt(pixels, frameSize, content, point);
    const main = mainRegion(await run(pixels, frameSize, content), clear ? 0.8 : 1.5, fills ? 1 : largestShare);
    if (!main) return null;
    const found = describe(main);
    // Something that spans the picture is more likely a wall, a table or a view.
    return clear && !fills && (found.width === 1 || found.height === 1) ? null : found;
  }

  // Look closely at one subject, and compare it with what is right around it.
  async function compare(pixels, frameSize, content, subject) {
    const left = Math.max(0, subject.left - subject.width * surroundings);
    const top = Math.max(0, subject.top - subject.height * surroundings);
    const width = Math.min(1, subject.left + subject.width * (1 + surroundings)) - left;
    const height = Math.min(1, subject.top + subject.height * (1 + surroundings)) - top;
    const colors = shrinkArea(pixels, frameSize, {
      x: content.x + left * content.width, y: content.y + top * content.height,
      width: width * content.width, height: height * content.height,
    });
    const grid = await outline(colors);
    const count = size * size;
    const channels = [0, 1, 2].map((channel) => shrink(colors.subarray(channel * count, (channel + 1) * count)));
    const across = (x) => (x - left) / width * gridSize;
    const down = (y) => (y - top) / height * gridSize;
    return compareSides(grid, channels, {
      left: across(subject.left), top: down(subject.top),
      right: across(subject.left + subject.width), bottom: down(subject.top + subject.height),
    }, gridSize);
  }

  // How much each part of the area belongs to a subject, from 0 to 255, as a square of 160 cells a side.
  async function matte(pixels, frameSize, content) {
    const input = modelInput(ort, shrinkArea(pixels, frameSize, content));
    return runModel(input, (outputs) => Uint8ClampedArray.from(onlyOutput(outputs).data, (value) => value * 255));
  }

  return { find, compare, matte };
}

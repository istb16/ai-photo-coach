import { colorCells, colorInput } from "./repair-models.js";

// Color a gray picture with what the model says about its parts.
const strength = 1.6;

function luma(pixels, count) {
  return Float32Array.from({ length: count }, (_, i) => 0.299 * pixels[4 * i] + 0.587 * pixels[4 * i + 1] + 0.114 * pixels[4 * i + 2]);
}

// Averages of a picture over the areas of a square grid. `channels` lie side by side for each pixel.
export function shrinkToSquare(values, width, height, channels, side) {
  const result = new Float32Array(side * side * channels);
  // How much of each row or column belongs to each cell.
  const shares = (length) => Array.from({ length: side }, (_, cell) => {
    const [from, to] = [cell * length / side, (cell + 1) * length / side];
    const parts = [];
    for (let at = Math.floor(from); at < Math.min(length, Math.ceil(to)); at += 1) parts.push([at, (Math.min(to, at + 1) - Math.max(from, at)) / (to - from)]);
    return parts;
  });
  const columns = shares(width);
  const rows = shares(height);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      for (const [row, down] of rows[y]) {
        for (const [column, across] of columns[x]) {
          for (let c = 0; c < channels; c += 1) result[(y * side + x) * channels + c] += values[(row * width + column) * channels + c] * down * across;
        }
      }
    }
  }
  return result;
}

// Average over a square around each pixel. At the edges, only over what is inside.
function average(values, width, height, reach) {
  const across = new Float32Array(values.length);
  const result = new Float32Array(values.length);
  const slide = (from, to, start, step, length) => {
    let sum = 0;
    for (let i = 0; i < Math.min(reach, length); i += 1) sum += from[start + i * step];
    for (let i = 0; i < length; i += 1) {
      if (i + reach < length) sum += from[start + (i + reach) * step];
      if (i > reach) sum -= from[start + (i - reach - 1) * step];
      to[start + i * step] = sum / (Math.min(length, i + reach + 1) - Math.max(0, i - reach));
    }
  };
  for (let y = 0; y < height; y += 1) slide(values, across, y * width, 1, width);
  for (let x = 0; x < width; x += 1) slide(across, result, x, width, height);
  return result;
}

function enlarge(cells, width, height) {
  const result = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const down = Math.max(0, Math.min(colorCells - 1.001, (y + 0.5) / height * colorCells - 0.5));
    const top = Math.floor(down);
    for (let x = 0; x < width; x += 1) {
      const right = Math.max(0, Math.min(colorCells - 1.001, (x + 0.5) / width * colorCells - 0.5));
      const left = Math.floor(right);
      const at = top * colorCells + left;
      const [u, v] = [right - left, down - top];
      result[y * width + x] = (cells[at] * (1 - u) + cells[at + 1] * u) * (1 - v)
        + (cells[at + colorCells] * (1 - u) + cells[at + colorCells + 1] * u) * v;
    }
  }
  return result;
}

// Let coarse colors follow the edges of the picture (a guided filter).
function followEdges(light, colors, width, height) {
  const reach = Math.max(2, Math.floor(Math.max(width, height) / 80));
  const smooth = (values) => average(values, width, height, reach);
  const each = (calculate) => Float32Array.from(light, (_, i) => calculate(i));
  const meanLight = smooth(light);
  const spread = smooth(each((i) => light[i] * light[i]));
  return colors.map((color) => {
    const mean = smooth(color);
    const shared = smooth(each((i) => light[i] * color[i]));
    const slope = each((i) => (shared[i] - meanLight[i] * mean[i]) / (spread[i] - meanLight[i] ** 2 + 0.001));
    const base = smooth(each((i) => mean[i] - slope[i] * meanLight[i]));
    const steep = smooth(slope);
    return each((i) => steep[i] * light[i] + base[i]);
  });
}

// Clothes that may be blue or red come out between the two. Purple is rare, so that they are better off blue or gray.
function calmPurple([a, b]) {
  for (let i = 0; i < a.length; i += 1) {
    const hue = Math.atan2(b[i], a[i]) * 180 / Math.PI;
    const share = 0.8 * Math.exp(-(((hue + 30) / 35) ** 2));
    a[i] *= 1 - share;
    b[i] *= 1 - 0.3 * share;
  }
}

const toLinear = (value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const toShown = (value) => 255 * (value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055);
const fromLab = (value) => value > 6 / 29 ? value ** 3 : 3 * (6 / 29) ** 2 * (value - 4 / 29);

// Returns the picture in color, with the light of the gray one.
export async function colorPhoto(pixels, width, height, guess) {
  const gray = luma(pixels, width * height);
  const cells = await guess(shrinkToSquare(gray, width, height, 1, colorInput));
  for (const values of cells) for (let i = 0; i < values.length; i += 1) values[i] *= strength;
  calmPurple(cells);
  const light = gray.map((value) => value / 255);
  const [a, b] = followEdges(light, cells.map((values) => enlarge(values, width, height)), width, height);
  const result = new Uint8ClampedArray(pixels.length);
  for (let i = 0; i < light.length; i += 1) {
    const level = Math.cbrt(Math.max(toLinear(light[i]), 1e-6));
    const y = level > 6 / 29 ? level : toLinear(light[i]) / (3 * (6 / 29) ** 2) + 4 / 29;
    const [X, Y, Z] = [0.95047 * fromLab(y + a[i] / 500), fromLab(y), 1.08883 * fromLab(y - b[i] / 200)];
    result[4 * i] = toShown(3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z);
    result[4 * i + 1] = toShown(-0.969266 * X + 1.8760108 * Y + 0.041556 * Z);
    result[4 * i + 2] = toShown(0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z);
    result[4 * i + 3] = pixels[4 * i + 3];
  }
  return result;
}

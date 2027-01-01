"use strict";

// Image and canvas helpers with no knowledge of the current view or output format.
const outputPaper = "#f4efe5";
const outputInk = "#24322d";
const outputFont = '-apple-system, "Hiragino Sans", system-ui, sans-serif';

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function luminance(red, green, blue) {
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

// From 0 to 1 between two limits, without a corner at either end.
function smoothstep(low, high, value) {
  const x = clamp((value - low) / (high - low), 0, 1);
  return x * x * (3 - 2 * x);
}

function createCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

// A canvas that stands in for a photo. The drawing code reads the size of an image from these two.
function createPhotoCopy(width, height) {
  const copy = createCanvas(width, height);
  copy.naturalWidth = width;
  copy.naturalHeight = height;
  copy.getContext("2d").imageSmoothingQuality = "high";
  return copy;
}

// A canvas for pixels that are read back. `quality` is how well pictures drawn on it at another size are smoothed.
function createPixelCanvas(width, height, quality = "low") {
  const canvas = createCanvas(width, height);
  const drawing = canvas.getContext("2d", { colorSpace: "srgb", willReadFrequently: true });
  drawing.imageSmoothingQuality = quality;
  return { canvas, drawing };
}

function limitedSize(width, height, longestSide) {
  const scale = Math.min(1, longestSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function coverFrame(width, height, ratio, offset = 0.5) {
  const cropWidth = Math.min(width, height * ratio);
  const cropHeight = Math.min(height, width / ratio);
  return [(width - cropWidth) * offset, (height - cropHeight) * offset, cropWidth, cropHeight];
}

// Where a cover frame can sit, from 0 to 1, to show a whole range of the photo. Null when it does not fit.
function positionShowing(range, width, height, ratio) {
  const [, , cropWidth, cropHeight] = coverFrame(width, height, ratio);
  const horizontal = width - cropWidth > 0.5;
  const span = horizontal ? width : height;
  const cropSpan = horizontal ? cropWidth : cropHeight;
  const lowest = Math.max(0, (horizontal ? range.right : range.bottom) * span - cropSpan);
  const highest = Math.min((horizontal ? range.left : range.top) * span, span - cropSpan);
  if (lowest > highest || span <= cropSpan) return null;
  return [lowest, highest].map((start) => start / (span - cropSpan));
}

function openImage(source) {
  const image = new Image();
  const url = source.file ? URL.createObjectURL(source.file) : source.url;
  image.src = url;
  return { image, url, local: Boolean(source.file) };
}

function releaseImage(resource) {
  if (!resource) return;
  if (resource.local) URL.revokeObjectURL(resource.url);
  resource.image.removeAttribute("src");
}

// Average over a square around each cell, with the edges repeated.
function boxAverage(values, width, height, reach) {
  const across = new Float32Array(values.length);
  const result = new Float32Array(values.length);
  const share = 1 / (2 * reach + 1);
  for (let y = 0; y < height; y += 1) {
    const first = y * width;
    const last = first + width - 1;
    let sum = values[first] * reach;
    for (let x = 0; x <= reach; x += 1) sum += values[Math.min(last, first + x)];
    for (let i = first; i <= last; i += 1) {
      across[i] = sum * share;
      const next = i + reach + 1;
      const previous = i - reach;
      sum += values[next < last ? next : last] - values[previous > first ? previous : first];
    }
  }
  // Go down row by row, which reads the memory in order.
  const sums = new Float64Array(width);
  for (let y = -reach; y <= reach; y += 1) {
    const row = clamp(y, 0, height - 1) * width;
    for (let x = 0; x < width; x += 1) sums[x] += across[row + x];
  }
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    const next = Math.min(height - 1, y + reach + 1) * width;
    const previous = Math.max(0, y - reach) * width;
    for (let x = 0; x < width; x += 1) {
      result[row + x] = sums[x] * share;
      sums[x] += across[next + x] - across[previous + x];
    }
  }
  return result;
}

// Read an image or canvas, or one [x, y, width, height] area of it, as size × size pixels.
function samplePixels(image, size, crop = []) {
  const { drawing } = createPixelCanvas(size, size);
  drawing.drawImage(image, ...crop, 0, 0, size, size);
  return drawing.getImageData(0, 0, size, size).data;
}

// Draw the source photo at the size used for picking points on it.
function drawSourcePreview(context, image, largestScale = Infinity) {
  const { naturalWidth: width, naturalHeight: height } = image;
  const { canvas } = context;
  const scale = Math.min(416 / width, 280 / height, largestScale);
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
}

function drawPickedPoint(context, x, y, radius = 4) {
  context.fillStyle = "#c4ffad";
  context.strokeStyle = "#24322d";
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  context.fill();
  context.stroke();
}

// Make a canvas over the picture as large as it needs to be, and clear it. Returns its scale.
function clearOverlay(overlay, drawing, largestSide = 900) {
  const { width, height } = limitedSize(canvas.width, canvas.height, largestSide);
  if (overlay.width !== width) overlay.width = width;
  if (overlay.height !== height) overlay.height = height;
  drawing.clearRect(0, 0, width, height);
  return width / canvas.width;
}

// Where an event on a canvas over the picture lies, in pixels of the picture. The picture keeps its shape inside the
// frame, which may leave room beside it.
function pointOnPicture(overlay, { clientX, clientY }) {
  const bounds = overlay.getBoundingClientRect();
  const scale = Math.min(bounds.width / canvas.width, bounds.height / canvas.height);
  return {
    x: (clientX - bounds.left - bounds.width / 2) / scale + canvas.width / 2,
    y: (clientY - bounds.top - bounds.height / 2) / scale + canvas.height / 2,
  };
}

// Break drawn text between words, or inside a word that is wider than the line.
function wrapText(context, value, font, maxWidth) {
  context.font = font;
  const text = value.trim().replace(/\s+/g, " ");
  const tokens = typeof Intl.Segmenter === "function"
    ? Array.from(new Intl.Segmenter(undefined, { granularity: "word" }).segment(text), ({ segment }) => segment)
    : text.match(/[A-Za-z0-9]+|./gu) ?? [];
  const lines = [];
  let line = "";
  for (const token of tokens) {
    if (token === " ") {
      if (line) line += token;
      continue;
    }
    if (line && context.measureText(line + token).width > maxWidth) {
      lines.push(line.trimEnd());
      line = "";
    }
    if (context.measureText(token).width <= maxWidth) {
      line += token;
      continue;
    }
    // A long unbroken token still has to fit the line.
    for (const character of token) {
      if (line && context.measureText(line + character).width > maxWidth) {
        lines.push(line);
        line = "";
      }
      line += character;
    }
  }
  if (line) lines.push(line);
  return lines;
}

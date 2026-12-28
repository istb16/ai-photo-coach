"use strict";

// Measure light, subjects and backgrounds in a small sample of a picture. The live camera and saved photos share this.
const sampleWidth = 48;
const sampleHeight = 64;

// Read one area of a canvas, given as shares of it, at the size of a sample.
function samplePicture(picture, { left, top, width, height }) {
  const sample = document.createElement("canvas");
  [sample.width, sample.height] = [sampleWidth, sampleHeight];
  const drawing = sample.getContext("2d", { willReadFrequently: true });
  drawing.drawImage(picture, left * picture.width, top * picture.height, width * picture.width, height * picture.height,
    0, 0, sampleWidth, sampleHeight);
  return drawing.getImageData(0, 0, sampleWidth, sampleHeight).data;
}

function lumaValues(pixels) {
  const luma = new Float32Array(pixels.length / 4);
  for (let i = 0; i < luma.length; i += 1) {
    luma[i] = luminance(pixels[4 * i], pixels[4 * i + 1], pixels[4 * i + 2]);
  }
  return luma;
}

// Provisional display-space values for the video preview, not exposure measurements.
function measureLight(pixels, width, height) {
  const luma = lumaValues(pixels);
  const clipped = new Uint8Array(luma.length);
  let total = 0;
  let centerTotal = 0;
  let centerCount = 0;
  let brightCount = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const point = y * width + x;
      total += luma[point];
      if (luma[point] >= 236) brightCount += 1;
      clipped[point] = Number(Math.min(pixels[4 * point], pixels[4 * point + 1], pixels[4 * point + 2]) >= 251);
      if (x >= width / 4 && x < width * 3 / 4 && y >= height / 4 && y < height * 3 / 4) {
        centerTotal += luma[point];
        centerCount += 1;
      }
    }
  }
  const [region] = foregroundRegions(clipped, width, height);
  return {
    mean: total / luma.length,
    center: centerTotal / centerCount,
    surroundings: (total - centerTotal) / (luma.length - centerCount),
    brightShare: brightCount / luma.length,
    // The largest area without any detail left.
    clipped: region ? {
      share: region.area / luma.length,
      left: region.left / width,
      top: region.top / height,
      width: (region.right - region.left) / width,
      height: (region.bottom - region.top) / height,
    } : null,
  };
}

// How much of an area still changes once its fine texture is averaged away. Grass, gravel and water turn even,
// while separate things such as shelves, cars and other people stay apart.
function measureVariety(pixels, width, height, points) {
  const reach = 2;
  const apart = 2 * reach + 1;
  const included = new Uint8Array(width * height);
  for (const point of points) included[point] = 1;
  const averages = new Float32Array(width * height * 4);
  for (const point of points) {
    const x = point % width;
    const y = Math.floor(point / width);
    const lastRow = Math.min(height - 1, y + reach);
    const lastColumn = Math.min(width - 1, x + reach);
    let red = 0;
    let green = 0;
    let blue = 0;
    let count = 0;
    for (let row = Math.max(0, y - reach); row <= lastRow; row += 1) {
      for (let column = Math.max(0, x - reach); column <= lastColumn; column += 1) {
        const near = row * width + column;
        if (!included[near]) continue;
        red += pixels[4 * near];
        green += pixels[4 * near + 1];
        blue += pixels[4 * near + 2];
        count += 1;
      }
    }
    averages[4 * point] = red / count;
    averages[4 * point + 1] = green / count;
    averages[4 * point + 2] = blue / count;
  }
  let pairs = 0;
  let different = 0;
  const compare = (first, second) => {
    if (!included[second]) return;
    pairs += 1;
    if (colorGap(averages, 4 * first, 4 * second) > 40) different += 1;
  };
  for (const point of points) {
    if (point % width + apart < width) compare(point, point + apart);
    if (point + apart * width < included.length) compare(point, point + apart * width);
  }
  return pairs ? different / pairs : 0;
}

// Look up how common a color is among some points. The points are sorted by green, so that a look at one color only
// visits those with nearly the same green.
function indexColors(pixels, points) {
  const starts = new Uint32Array(257);
  for (const point of points) starts[pixels[4 * point + 1] + 1] += 1;
  for (let green = 0; green < 256; green += 1) starts[green + 1] += starts[green];
  const next = starts.slice();
  const reds = new Uint8Array(points.length);
  const blues = new Uint8Array(points.length);
  for (const point of points) {
    const place = next[pixels[4 * point + 1]]++;
    reds[place] = pixels[4 * point];
    blues[place] = pixels[4 * point + 2];
  }

  // Whether at least `share` of the points have nearly the color of one pixel.
  return function isAmong(point, reach, share) {
    const red = pixels[4 * point];
    const green = pixels[4 * point + 1];
    const blue = pixels[4 * point + 2];
    const end = starts[Math.min(256, green + reach)];
    let missing = points.length * share;
    for (let place = starts[Math.max(0, green - reach + 1)]; place < end; place += 1) {
      if (Math.abs(reds[place] - red) >= reach || Math.abs(blues[place] - blue) >= reach) continue;
      missing -= 1;
      if (missing <= 0) return true;
    }
    return false;
  };
}

// How light the lightest parts of the subject itself are. Its frame also shows the background, such as the sky
// behind a person, so leave out the light pixels that look like the surroundings, and the blurred edge next to them.
// Null when too little is left to tell.
function lightestPart(luma, width, inside, aroundMean, isAround) {
  const background = new Uint8Array(luma.length);
  for (const point of inside) background[point] = Number(luma[point] > aroundMean * 0.6 && isAround(point, 24, 0.03));
  const own = Float32Array.from(inside.filter((point) => !background[point] && !background[point - 1] && !background[point + 1]
    && !background[point - width] && !background[point + width]), (point) => luma[point]).sort();
  return own.length <= inside.length * 0.15 ? null : own[Math.floor(own.length * 0.9)];
}

// Compare the subject's frame with the area right around it.
function measureSubject(pixels, width, height, subject) {
  const luma = lumaValues(pixels);
  const left = subject.left * width;
  const top = subject.top * height;
  const right = left + subject.width * width;
  const bottom = top + subject.height * height;
  const within = (x, y, sideways, upright) => x >= left - sideways && x < right + sideways
    && y >= top - upright && y < bottom + upright;
  const marginX = (right - left) * 0.4;
  const marginY = (bottom - top) * 0.4;
  const inside = [];
  const core = [];
  const around = [];
  let edges = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const point = y * width + x;
      if (within(x, y, 0, 0)) {
        inside.push(point);
        // The corners of the frame usually show the background.
        if (within(x, y, -(right - left) / 5, -(bottom - top) / 5)) core.push(point);
      } else if (!within(x, y, 1.5, 1.5) && within(x, y, marginX + 1.5, marginY + 1.5)) {
        around.push(point);
        const across = x + 1 < width ? Math.abs(luma[point] - luma[point + 1]) : 0;
        const down = y + 1 < height ? Math.abs(luma[point] - luma[point + width]) : 0;
        if (Math.max(across, down) > 26) edges += 1;
      }
    }
  }
  // Too little is visible of the subject or its surroundings to compare them.
  if (core.length < 20 || around.length < 120) return null;

  const channelMean = (points, channel) => points.reduce((sum, point) => sum + pixels[4 * point + channel], 0) / points.length;
  const aroundMean = around.reduce((sum, point) => sum + luma[point], 0) / around.length;
  const levels = Float32Array.from(inside, (point) => luma[point]).sort();
  const isAround = indexColors(pixels, around);
  const shareAmong = (points, isAmong) => points.filter((point) => isAmong(point, 16, 0.05)).length / points.length;
  return {
    // The darkest parts of the frame. A subject that is dark all over has them, whatever shows behind it.
    darkest: levels[Math.floor(levels.length * 0.2)],
    // The lighter parts: dark clothes or hair alone do not make a subject dark.
    highlights: levels[Math.floor(levels.length * 0.85)],
    lightest: lightestPart(luma, width, inside, aroundMean, isAround),
    around: aroundMean,
    colorGap: Math.max(...[0, 1, 2].map((channel) =>
      Math.abs(channelMean(core, channel) - channelMean(around, channel)))),
    // How much of the subject has colors that are also around it, and the other way round.
    colorsAround: shareAmong(core, isAround),
    colorsInside: shareAmong(around, indexColors(pixels, core)),
    detail: edges / around.length,
    variety: measureVariety(pixels, width, height, around),
  };
}

function horizontalBoundary(pixels, width, height) {
  // Require one long, nearly level boundary between two locally consistent tones.
  // The result is a visual reference only: a pixel boundary cannot identify the horizon.
  const luma = lumaValues(pixels);
  const peaks = [];
  for (let y = Math.ceil(height / 5); y < height * 0.8; y += 1) {
    let rising = 0;
    let falling = 0;
    const margin = Math.floor(width / 10);
    for (let x = margin; x < width - margin; x += 1) {
      const above = luma[(y - 2) * width + x];
      const below = luma[(y + 1) * width + x];
      if (Math.abs(above - luma[(y - 5) * width + x]) > 14
        || Math.abs(below - luma[(y + 4) * width + x]) > 14) continue;
      if (above - below >= 32) falling += 1;
      if (below - above >= 32) rising += 1;
    }
    const support = Math.max(rising, falling) / (width - 2 * margin);
    if (support >= 0.9) peaks.push(y);
  }
  const best = peaks[Math.floor(peaks.length / 2)];
  if (best === undefined || peaks.at(-1) - peaks[0] > 3) return null;
  return best / height;
}

function colorGap(pixels, first, second) {
  return Math.max(
    Math.abs(pixels[first] - pixels[second]),
    Math.abs(pixels[first + 1] - pixels[second + 1]),
    Math.abs(pixels[first + 2] - pixels[second + 2]),
  );
}

function backgroundColors(pixels, width, height) {
  let border = [];
  for (let x = 0; x < width; x += 2) {
    border.push(x * 4, ((height - 1) * width + x) * 4);
  }
  for (let y = 1; y < height - 1; y += 2) {
    border.push(y * width * 4, (y * width + width - 1) * 4);
  }

  const total = border.length;
  const colors = [];
  while (colors.length < 3 && border.length > total * 0.18) {
    let bestColor;
    let bestCount = 0;
    for (const color of border) {
      let count = 0;
      for (const point of border) {
        if (colorGap(pixels, color, point) < 29) count += 1;
      }
      if (count > bestCount) {
        bestColor = color;
        bestCount = count;
      }
    }
    if (bestCount < total * 0.14) break;
    colors.push(bestColor);
    border = border.filter((point) => colorGap(pixels, bestColor, point) >= 29);
  }

  return border.length <= total * 0.22 ? colors : [];
}

function foregroundRegions(mask, width, height) {
  const queue = new Int32Array(mask.length);
  const regions = [];

  function add(point, end) {
    if (!mask[point]) return end;
    mask[point] = 0;
    queue[end] = point;
    return end + 1;
  }

  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start]) continue;
    let end = add(start, 0);
    let left = width;
    let right = 0;
    let top = height;
    let bottom = 0;
    for (let head = 0; head < end; head += 1) {
      const point = queue[head];
      const x = point % width;
      const y = Math.floor(point / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      if (x > 0) end = add(point - 1, end);
      if (x + 1 < width) end = add(point + 1, end);
      if (y > 0) end = add(point - width, end);
      if (y + 1 < height) end = add(point + width, end);
    }

    if (end >= mask.length * 0.012) {
      regions.push({ left, right: right + 1, top, bottom: bottom + 1, area: end });
    }
  }
  return regions.sort((first, second) => second.area - first.area);
}

function findSubject(pixels, width, height) {
  // Infer only a distinct region against the visible background. Busy scenes may not yield a candidate.
  const colors = backgroundColors(pixels, width, height);
  if (!colors.length) return null;

  const mask = new Uint8Array(width * height);
  for (let point = 0; point < mask.length; point += 1) {
    mask[point] = Number(colors.every((color) => colorGap(pixels, 4 * point, color) >= 43));
  }

  const regions = foregroundRegions(mask, width, height);
  const [main, rival] = regions;
  if (!main || main.area > mask.length * 0.58) return null;
  if (rival && rival.area >= main.area * 0.58) return null;
  if (regions.slice(1).reduce((sum, region) => sum + region.area, 0) >= main.area) return null;

  const regionWidth = main.right - main.left;
  const regionHeight = main.bottom - main.top;
  const fullWidth = main.left === 0 && main.right === width;
  const fullHeight = main.top === 0 && main.bottom === height;
  if (regionWidth < 5 || regionHeight < 6 || fullWidth || fullHeight) return null;
  if (main.area < regionWidth * regionHeight * 0.36) return null;

  return {
    left: main.left / width,
    top: main.top / height,
    width: regionWidth / width,
    height: regionHeight / height,
  };
}

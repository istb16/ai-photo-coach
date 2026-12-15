"use strict";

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

function framingCue(subject) {
  if (!subject) return "uncertain";

  const x = subject.left + subject.width / 2 - 0.5;
  const y = subject.top + subject.height / 2 - 0.5;
  // Moving the camera toward the subject shifts the subject toward the center of the preview.
  if (Math.abs(x) >= 0.125 && Math.abs(x) >= Math.abs(y)) {
    return x > 0 ? "right" : "left";
  }
  if (Math.abs(y) >= 0.15) return y > 0 ? "down" : "up";
  if (Math.abs(x) >= 0.125) return x > 0 ? "right" : "left";

  const nearEdge = subject.left < 0.035 || subject.top < 0.035
    || subject.left + subject.width > 0.965 || subject.top + subject.height > 0.965;
  if (nearEdge) return "edge";

  // Image occupancy suggests a tighter view, without estimating a physical distance.
  if (subject.width < 0.27 && subject.height < 0.30) return "closer";
  return "framed";
}

function nearbySubject(first, second) {
  if (!first || !second) return first === second;
  return Math.abs(first.left - second.left) < 0.12
    && Math.abs(first.top - second.top) < 0.12
    && Math.abs(first.width - second.width) < 0.15
    && Math.abs(first.height - second.height) < 0.15;
}

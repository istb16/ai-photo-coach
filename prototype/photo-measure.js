"use strict";

// Measure a saved photo's pixels: how sharp each part is, and how far its straight lines lean.
// docs/verification/photo-review.md has the photos these limits were chosen on.
const sharpnessBlock = 32;

// Averaging removes much of the fine contrast in a sharp area and little in a blurry one, whatever the subject.
// Each block gets the share removed, or null where it has too little contrast to tell.
function measureSharpness(luma, width, height) {
  const blocks = [];
  const reach = 5;
  for (let top = 0; top + sharpnessBlock <= height; top += sharpnessBlock) {
    for (let left = 0; left + sharpnessBlock <= width; left += sharpnessBlock) {
      let sharpness = null;
      for (const step of [1, width]) {
        let fine = 0;
        let kept = 0;
        let contrast = 0;
        for (let y = Math.max(top, reach); y < Math.min(top + sharpnessBlock, height - reach); y += 1) {
          for (let x = Math.max(left, reach); x < Math.min(left + sharpnessBlock, width - reach); x += 1) {
            const point = y * width + x;
            const change = Math.abs(luma[point + step] - luma[point]);
            // The same change once every pixel is the average of nine in a row.
            const averaged = Math.abs(luma[point + 5 * step] - luma[point - 4 * step]) / 9;
            fine += change;
            kept += Math.min(change, averaged);
            contrast = Math.max(contrast, Math.abs(luma[point + 4 * step] - luma[point - 4 * step]));
          }
        }
        if (contrast >= 40) sharpness = Math.max(sharpness ?? 0, 1 - kept / fine);
      }
      blocks.push({ x: (left + sharpnessBlock / 2) / width, y: (top + sharpnessBlock / 2) / height, sharpness });
    }
  }
  return blocks;
}

// The sharpest parts decide, so a soft background never counts against a photo.
function sharpestPart(blocks) {
  const values = blocks.flatMap(({ sharpness }) => sharpness === null ? [] : [sharpness]).sort((a, b) => a - b);
  return values.length < 4 ? null : values[Math.floor((values.length - 1) * 0.9)];
}

// Find the angle at which edge points line up best. `points` alternates the position along the line and across it.
function strongestLine(points, size) {
  const limit = 15;
  const step = 0.5;
  const strengths = [];
  let best = null;
  for (let angle = -limit; angle <= limit; angle += step) {
    const slope = Math.tan(angle * Math.PI / 180);
    const scale = Math.cos(angle * Math.PI / 180);
    const counts = new Uint16Array(size * 2);
    for (let i = 0; i < points.length; i += 2) {
      counts[Math.round((points[i + 1] - slope * points[i]) * scale) + size] += 1;
    }
    let strength = 0;
    let longest = 0;
    for (const count of counts) {
      strength += count * count;
      longest = Math.max(longest, count);
    }
    strengths.push(strength);
    if (!best || strength > best.strength) best = { angle, strength, longest };
  }
  const usual = strengths.sort((a, b) => a - b)[Math.floor(strengths.length / 2)];
  return { angle: best.angle, clarity: usual ? best.strength / usual : 0, length: best.longest };
}

// How many degrees the scene leans clockwise, or null without lines that agree.
// Slopes, stairs and buildings seen at an angle also have slanted lines, so most photos give null.
function measureLean(luma, width, height) {
  const level = [];
  const upright = [];
  const halves = [[], []];
  const nearly = Math.tan(17 * Math.PI / 180);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const point = y * width + x;
      const [a, b, c] = [luma[point - width - 1], luma[point - width], luma[point - width + 1]];
      const [d, e] = [luma[point - 1], luma[point + 1]];
      const [f, g, h] = [luma[point + width - 1], luma[point + width], luma[point + width + 1]];
      const across = Math.abs(c + 2 * e + h - a - 2 * d - f);
      const down = Math.abs(f + 2 * g + h - a - 2 * b - c);
      if (Math.max(across, down) < 90) continue;
      const fromCenter = [x - width / 2, y - height / 2];
      if (across < nearly * down) {
        level.push(fromCenter[0], fromCenter[1]);
      } else if (down < nearly * across) {
        upright.push(-fromCenter[1], fromCenter[0]);
        halves[Number(fromCenter[0] > 0)].push(-fromCenter[1], fromCenter[0]);
      }
    }
  }
  const size = Math.ceil(Math.hypot(width, height));
  const [left, right] = halves.map((points) => strongestLine(points, size));
  const horizon = strongestLine(level, size);
  // Tilting the camera up makes uprights lean toward each other, so both halves must lean the same way.
  const uprightsAgree = [left, right].every(({ clarity, length }) => clarity >= 1.5 && length >= 60)
    && Math.abs(left.angle - right.angle) <= 1.5;
  const uprightLean = uprightsAgree ? (left.angle + right.angle) / 2 : null;
  if (horizon.clarity < 2 || horizon.length < 250) return uprightLean;
  if (uprightLean !== null) {
    return Math.abs(uprightLean - horizon.angle) <= 1.5 ? (uprightLean + horizon.angle) / 2 : null;
  }
  // A level edge that leans while the uprights stand straight is seen at an angle.
  const { angle, clarity, length } = strongestLine(upright, size);
  return clarity >= 1.3 && length >= 50 && Math.abs(angle - horizon.angle) > 2 ? null : horizon.angle;
}

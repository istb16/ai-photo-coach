"use strict";

// Measure a saved photo's pixels: how sharp each part is, whether the camera moved, and how far straight lines lean.
// docs/verification/photo-review.md has the photos these limits were chosen on.
const sharpnessBlock = 32;

// The value that a share of all values is below. It sorts only the values close to it, which a large photo needs.
function valueAtShare(values, share) {
  const place = Math.floor(values.length * share);
  const counts = new Uint32Array(256);
  for (let i = 0; i < values.length; i += 1) counts[Math.floor(values[i])] += 1;
  let level = 0;
  let below = 0;
  while (below + counts[level] <= place) {
    below += counts[level];
    level += 1;
  }
  const close = [];
  for (let i = 0; i < values.length; i += 1) if (Math.floor(values[i]) === level) close.push(values[i]);
  return close.sort((first, second) => first - second)[place - below];
}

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

// Eight directions, 22.5 degrees apart, as the two points 9 pixels from each other across an edge.
const edgeDirections = Array.from({ length: 8 }, (_, index) => {
  const [x, y] = [Math.cos(index * Math.PI / 8), Math.sin(index * Math.PI / 8)].map((share) => Math.round(share * 4.5));
  return { x, y, distance: 2 * Math.hypot(x, y) };
});

// The slopes halfway between two of these directions.
const halfwaySlopes = [1, 3, 5, 7].map((step) => Math.tan(step * Math.PI / 16));

// The index of the direction closest to a brightness gradient. Opposite gradients share one.
function closestDirection(across, down) {
  const flat = Math.abs(across);
  const steep = Math.abs(down);
  let turn = 0;
  while (turn < 4 && steep >= flat * halfwaySlopes[turn]) turn += 1;
  return (across < 0) === (down < 0) ? turn : (8 - turn) % 8;
}

// Half the size in each direction, with every pixel the average of four.
function halved(luma, width, height) {
  const small = { width: Math.floor(width / 2), height: Math.floor(height / 2) };
  small.luma = new Float32Array(small.width * small.height);
  for (let y = 0; y < small.height; y += 1) {
    for (let x = 0; x < small.width; x += 1) {
      const point = 2 * (y * width + x);
      small.luma[y * small.width + x] = (luma[point] + luma[point + 1] + luma[point + width] + luma[point + width + 1]) / 4;
    }
  }
  return small;
}

// How sharp the typical and the sharpest blocks are in each direction, and how many blocks have edges facing it.
function measureDirections(luma, width, height, blockSize) {
  const columns = Math.floor(width / blockSize);
  const rows = Math.floor(height / blockSize);
  const reach = 5;
  // For each block and direction: the contrast between neighbors, what averaging nine pixels keeps, and the edge points.
  const edges = new Float32Array(columns * rows * 24);
  const offsets = edgeDirections.map(({ x, y }) => y * width + x);
  for (let y = reach; y < Math.min(rows * blockSize, height - reach); y += 1) {
    for (let x = reach; x < Math.min(columns * blockSize, width - reach); x += 1) {
      const point = y * width + x;
      const falling = luma[point + width + 1] - luma[point - width - 1];
      const rising = luma[point - width + 1] - luma[point + width - 1];
      const across = (2 * (luma[point + 1] - luma[point - 1]) + falling + rising) / 8;
      const down = (2 * (luma[point + width] - luma[point - width]) + falling - rising) / 8;
      // Math.hypot is many times slower, and this runs for every pixel.
      const change = Math.sqrt(across * across + down * down);
      if (change < 1.5) continue;
      const direction = closestDirection(across, down);
      const contrast = Math.abs(luma[point + offsets[direction]] - luma[point - offsets[direction]]);
      if (contrast < 16) continue;
      const block = Math.floor(y / blockSize) * columns + Math.floor(x / blockSize);
      const at = 3 * (8 * block + direction);
      edges[at] += change;
      edges[at + 1] += Math.min(change, contrast / edgeDirections[direction].distance);
      edges[at + 2] += 1;
    }
  }
  // Count edges in the directions next to it too.
  return edgeDirections.map((_, direction) => {
    const values = [];
    for (let block = 0; block < columns * rows; block += 1) {
      const [before, at, after] = [7, 0, 1].map((turn) => 3 * (8 * block + (direction + turn) % 8));
      const [fine, kept, count] = [0, 1, 2].map((part) => edges[before + part] + 2 * edges[at + part] + edges[after + part]);
      if (count >= blockSize * blockSize / 16) values.push(1 - kept / fine);
    }
    values.sort((a, b) => a - b);
    const ranked = (share) => values[Math.floor((values.length - 1) * share)] ?? 0;
    return { count: values.length, typical: ranked(0.5), sharpest: ranked(0.98) };
  });
}

// A camera that moves in one direction softens only the edges across its path, and all of them alike.
// Compare edges facing each direction with those at a right angle. Below 1 is a streaked photo, and null cannot tell.
function measureStreaks(luma, width, height) {
  const small = halved(luma, width, height);
  const full = measureDirections(luma, width, height, sharpnessBlock);
  const half = measureDirections(small.luma, small.width, small.height, sharpnessBlock / 2);
  const compare = (directions, fewest, limit) => directions.flatMap((along, direction) => {
    const beside = directions[(direction + 4) % 8];
    // Stripes, a horizon or one simple shape have few edges in the other direction, which says nothing about the camera.
    if (Math.min(along.count, beside.count) < fewest || along.count < beside.count * 0.35) return [];
    // One sharp edge across the path means that the camera was still, and only something in the picture moved.
    const still = along.sharpest >= 0.6 || (directions === half && full[direction].count >= 4 && full[direction].sharpest >= 0.5);
    const share = Math.max(along.typical / beside.typical, along.sharpest / beside.sharpest) / limit;
    return [still ? Math.max(1, share) : share];
  });
  // A long movement leaves edges too soft to count at full size. At half size, the same nine pixels reach twice as far.
  const streaks = [...compare(full, 80, 0.72), ...compare(half, 30, 0.8)];
  return streaks.length ? Math.min(...streaks) : null;
}

// Find the angle at which edge points line up best. `points` alternates the position along the line and across it.
function strongestLine(points, size) {
  const limit = 15;
  const step = 0.5;
  const strengths = [];
  const counts = new Uint16Array(size * 2);
  let best = null;
  for (let angle = -limit; angle <= limit; angle += step) {
    const slope = Math.tan(angle * Math.PI / 180);
    const scale = Math.cos(angle * Math.PI / 180);
    counts.fill(0);
    for (let i = 0; i < points.length; i += 2) {
      counts[Math.round((points[i + 1] - slope * points[i]) * scale) + size] += 1;
    }
    let strength = 0;
    let longest = 0;
    for (let i = 0; i < counts.length; i += 1) {
      strength += counts[i] * counts[i];
      if (counts[i] > longest) longest = counts[i];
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
      const falling = luma[point + width + 1] - luma[point - width - 1];
      const rising = luma[point - width + 1] - luma[point + width - 1];
      const across = Math.abs(2 * (luma[point + 1] - luma[point - 1]) + falling + rising);
      const down = Math.abs(2 * (luma[point + width] - luma[point - width]) + falling - rising);
      if (across < 90 && down < 90) continue;
      const right = x - width / 2;
      const low = y - height / 2;
      if (across < nearly * down) {
        level.push(right, low);
      } else if (down < nearly * across) {
        upright.push(-low, right);
        halves[Number(right > 0)].push(-low, right);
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

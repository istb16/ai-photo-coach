"use strict";

// Estimate how the whole picture moved between two small grayscale samples, in pixels of the sample.
// Returns null when there is too little texture, or when its parts moved in different ways.
function pictureShift(before, after, width, height) {
  const reach = 4;
  let nearest = { x: 0, y: 0, difference: Infinity };
  for (let y = -reach; y <= reach; y += 1) {
    for (let x = -reach; x <= reach; x += 1) {
      let difference = 0;
      for (let row = reach; row < height - reach; row += 2) {
        for (let column = reach; column < width - reach; column += 2) {
          difference += Math.abs(before[row * width + column] - after[(row + y) * width + column + x]);
        }
      }
      if (difference < nearest.difference) nearest = { x, y, difference };
    }
  }

  // Refine the whole-pixel match in each part of the picture from its brightness gradients.
  const parts = [];
  const columns = 4;
  const rows = 5;
  const partWidth = Math.floor((width - 2 * reach - 2) / columns);
  const partHeight = Math.floor((height - 2 * reach - 2) / rows);
  for (let part = 0; part < columns * rows; part += 1) {
    const left = reach + 1 + (part % columns) * partWidth;
    const top = reach + 1 + Math.floor(part / columns) * partHeight;
    let xx = 0;
    let xy = 0;
    let yy = 0;
    let xt = 0;
    let yt = 0;
    for (let row = top; row < top + partHeight; row += 1) {
      for (let column = left; column < left + partWidth; column += 1) {
        const from = row * width + column;
        const to = (row + nearest.y) * width + column + nearest.x;
        const across = (before[from + 1] - before[from - 1] + after[to + 1] - after[to - 1]) / 4;
        const down = (before[from + width] - before[from - width] + after[to + width] - after[to - width]) / 4;
        const change = before[from] - after[to];
        xx += across * across;
        xy += across * down;
        yy += down * down;
        xt += across * change;
        yt += down * change;
      }
    }
    const weakest = (xx + yy - Math.hypot(xx - yy, 2 * xy)) / 2;
    if (weakest < partWidth * partHeight * 4) continue;
    const scale = xx * yy - xy * xy;
    parts.push({
      x: nearest.x + clamp((yy * xt - xy * yt) / scale, -1.5, 1.5),
      y: nearest.y + clamp((xx * yt - xy * xt) / scale, -1.5, 1.5),
    });
  }
  if (parts.length < 5) return null;
  const middle = (values) => values.sort((first, second) => first - second)[Math.floor(values.length / 2)];
  const shift = { x: middle(parts.map(({ x }) => x)), y: middle(parts.map(({ y }) => y)) };
  const agreeing = parts.filter(({ x, y }) => Math.hypot(x - shift.x, y - shift.y) < 0.6).length;
  return agreeing >= parts.length * 0.6 ? shift : null;
}

// Tell an unsteady hand from panning: shaking moves the picture back and forth.
function createShakeMeter() {
  const usualInterval = 280;
  const neededSteps = 5;
  let previous = null;
  let sampledAt = -Infinity;
  let steps = [];

  function clear() {
    previous = null;
    steps = [];
  }

  function add(pixels, width, height, now) {
    const interval = now - sampledAt;
    if (previous && interval < usualInterval / 2) return;
    const luma = lumaValues(pixels);
    const shift = previous && interval < usualInterval * 3 ? pictureShift(previous, luma, width, height) : null;
    if (shift) steps = [...steps, shift].slice(-neededSteps - 1);
    else steps = [];
    previous = luma;
    sampledAt = now;
  }

  // Average movement per check in pixels of the sample, 0 while panning, or null when it cannot be told.
  function level() {
    if (steps.length < neededSteps) return null;
    const path = steps.reduce((sum, { x, y }) => sum + Math.hypot(x, y), 0);
    const net = Math.hypot(steps.reduce((sum, { x }) => sum + x, 0), steps.reduce((sum, { y }) => sum + y, 0));
    return net < path / 2 ? path / steps.length : 0;
  }

  return { add, level, clear };
}

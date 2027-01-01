// Fill marked places without any model: look for similar places elsewhere in the photo and rebuild the hole from them.
//
// From coarse to fine, each small patch that touches the hole finds the known patch most like it (PatchMatch), and the
// overlapping finds are averaged. The finest step copies single pixels, so that texture stays sharp.
const reach = 3; // patches are 7×7
let state = 1;
export const random = () => { state = Math.imul(state ^ (state >>> 15), state | 1); state ^= state + Math.imul(state ^ (state >>> 7), state | 61); return ((state ^ (state >>> 14)) >>> 0) / 4294967296; };

// Values lie as r, g, b, and how busy the place is in both directions.
export const depth = 5;

function halve({ w, h, values, hole }) {
  const W = Math.max(1, w >> 1), H = Math.max(1, h >> 1), next = { w: W, h: H, values: new Float32Array(W * H * depth), hole: new Uint8Array(W * H) };
  const kernel = [1, 3, 3, 1];
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    let sum = 0; const to = (y * W + x) * depth, totals = [0, 0, 0, 0, 0];
    let marked = 0;
    for (let j = 0; j < 4; j += 1) for (let i = 0; i < 4; i += 1) {
      const X = Math.min(w - 1, Math.max(0, 2 * x - 1 + i)), Y = Math.min(h - 1, Math.max(0, 2 * y - 1 + j)), at = Y * w + X;
      if (hole[at]) { if (i % 3 && j % 3) marked += 1; continue; }
      const weight = kernel[i] * kernel[j]; sum += weight;
      for (let c = 0; c < depth; c += 1) totals[c] += weight * values[at * depth + c];
    }
    next.hole[y * W + x] = marked ? 1 : 0;
    if (sum) for (let c = 0; c < depth; c += 1) next.values[to + c] = totals[c] / sum;
  }
  return next;
}

// How busy each place is, away from the hole: tells grass from sky where both have the same average color.
function addTexture(level) {
  const { w, h, values, hole } = level;
  const raw = new Float32Array(w * h * 2);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const at = y * w + x, light = (i) => 0.3 * values[i * depth] + 0.6 * values[i * depth + 1] + 0.1 * values[i * depth + 2];
    if (hole[at]) continue;
    const right = x + 1 < w && !hole[at + 1] ? at + 1 : at, below = y + 1 < h && !hole[at + w] ? at + w : at;
    raw[2 * at] = Math.abs(light(right) - light(at)); raw[2 * at + 1] = Math.abs(light(below) - light(at));
  }
  // Averages over 11×11 pixels, from running sums.
  const r = 5, W = w + 1, sums = new Float64Array(W * (h + 1) * 3);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) for (let c = 0; c < 3; c += 1) {
    const at = y * w + x, value = hole[at] ? 0 : c < 2 ? raw[2 * at + c] : 1;
    sums[((y + 1) * W + x + 1) * 3 + c] = value + sums[(y * W + x + 1) * 3 + c] + sums[((y + 1) * W + x) * 3 + c] - sums[(y * W + x) * 3 + c];
  }
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const [l, t, R, b] = [Math.max(0, x - r), Math.max(0, y - r), Math.min(w, x + r + 1), Math.min(h, y + r + 1)];
    const box = (c) => sums[(b * W + R) * 3 + c] - sums[(t * W + R) * 3 + c] - sums[(b * W + l) * 3 + c] + sums[(t * W + l) * 3 + c];
    const n = box(2) || 1, to = (y * w + x) * depth;
    values[to + 3] = 3 * box(0) / n; values[to + 4] = 3 * box(1) / n;
  }
}

// The first guess at the coarsest size: from the edge of the hole inward, the average of what is known around.
function spreadInward({ w, h, values, hole }) {
  const left = Uint8Array.from(hole);
  for (let more = true; more;) {
    more = false; const ready = [];
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const at = y * w + x; if (!left[at]) continue;
      const totals = [0, 0, 0, 0, 0]; let n = 0;
      for (let dy = -1; dy < 2; dy += 1) for (let dx = -1; dx < 2; dx += 1) {
        const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h || left[Y * w + X]) continue;
        n += 1; for (let c = 0; c < depth; c += 1) totals[c] += values[(Y * w + X) * depth + c];
      }
      if (n) ready.push([at, totals.map((v) => v / n)]);
    }
    for (const [at, value] of ready) { values.set(value, at * depth); left[at] = 0; more = true; }
  }
}

// Move the hole toward the rough picture.
function follow({ w, h, values, hole }, { side, values: rough }, share) {
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const at = y * w + x; if (!hole[at]) continue;
    const X = Math.max(0, Math.min(side - 1.001, (x + 0.5) / w * side - 0.5)), Y = Math.max(0, Math.min(side - 1.001, (y + 0.5) / h * side - 0.5));
    const i = Math.floor(X), j = Math.floor(Y), f = X - i, g = Y - j;
    for (let c = 0; c < 3; c += 1) {
      const v = (a, b) => rough[(b * side + a) * 3 + c];
      const value = (v(i, j) * (1 - f) + v(i + 1, j) * f) * (1 - g) + (v(i, j + 1) * (1 - f) + v(i + 1, j + 1) * f) * g;
      values[at * depth + c] += (value - values[at * depth + c]) * share;
    }
  }
}

export function prepare(level) {
  const { w, h, hole } = level;
  // Which patches can be copied from (all known, inside the photo), and which touch the hole.
  const W = w + 1, sums = new Int32Array(W * (h + 1));
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) sums[(y + 1) * W + x + 1] = hole[y * w + x] + sums[y * W + x + 1] + sums[(y + 1) * W + x] - sums[y * W + x];
  const source = new Uint8Array(w * h), targets = [], sources = [];
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const [l, t, r, b] = [Math.max(0, x - reach), Math.max(0, y - reach), Math.min(w, x + reach + 1), Math.min(h, y + reach + 1)];
    const inside = sums[b * W + r] - sums[t * W + r] - sums[b * W + l] + sums[t * W + l];
    if (inside) targets.push(y * w + x);
    else if (x >= reach && y >= reach && x < w - reach && y < h - reach) { source[y * w + x] = 1; sources.push(y * w + x); }
  }
  return { ...level, source, sources, targets: Int32Array.from(targets) };
}

export function distance({ w, h, values }, a, b, limit) {
  const ax = a % w, ay = (a - ax) / w; let sum = 0;
  for (let dy = -reach; dy <= reach; dy += 1) {
    if (ay + dy < 0 || ay + dy >= h) continue;
    for (let dx = -reach; dx <= reach; dx += 1) {
      if (ax + dx < 0 || ax + dx >= w) continue;
      let p = (a + dy * w + dx) * depth, q = (b + dy * w + dx) * depth;
      for (let c = 0; c < depth; c += 1, p += 1, q += 1) { const d = values[p] - values[q]; sum += d * d; }
    }
    if (sum > limit) return sum;
  }
  return sum;
}

function search(level, match, cost, rounds) {
  const { w, h, source, targets } = level;
  for (const at of targets) cost[at] = distance(level, at, match[at], Infinity);
  for (let round = 0; round < rounds; round += 1) {
    const step = round % 2 ? -1 : 1;
    for (let n = 0; n < targets.length; n += 1) {
      const at = targets[step > 0 ? n : targets.length - 1 - n], x = at % w, y = (at - x) / w;
      let best = match[at], least = cost[at];
      const attempt = (X, Y) => {
        if (X < 0 || Y < 0 || X >= w || Y >= h) return;
        const to = Y * w + X; if (!source[to] || to === best) return;
        const d = distance(level, at, to, least); if (d < least) { least = d; best = to; }
      };
      // The neighbors' finds, moved along.
      if (x - step >= 0 && x - step < w && match[at - step] >= 0) { const m = match[at - step]; attempt(m % w + step, Math.floor(m / w)); }
      if (y - step >= 0 && y - step < h && match[at - step * w] >= 0) { const m = match[at - step * w]; attempt(m % w, Math.floor(m / w) + step); }
      for (let size = Math.max(w, h); size >= 1; size /= 2) {
        const bx = best % w, by = Math.floor(best / w);
        attempt(Math.round(bx + (2 * random() - 1) * size), Math.round(by + (2 * random() - 1) * size));
      }
      match[at] = best; cost[at] = least;
    }
  }
}

// New values for the hole from what the patches found. `sharp` takes the best patch alone instead of an average.
function rebuild(level, match, cost, sharp) {
  const { w, h, values, hole, targets } = level, next = [];
  let change = 0;
  const costs = new Float32Array(49), from = new Int32Array(49);
  for (const at of targets) {
    if (!hole[at]) continue;
    const x = at % w, y = (at - x) / w; let n = 0;
    for (let dy = -reach; dy <= reach; dy += 1) for (let dx = -reach; dx <= reach; dx += 1) {
      const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
      const patch = Y * w + X; if (match[patch] < 0) continue;
      costs[n] = cost[patch]; from[n] = match[patch] - dy * w - dx; n += 1;
    }
    let least = 0; for (let i = 1; i < n; i += 1) if (costs[i] < costs[least]) least = i;
    const totals = [0, 0, 0, 0, 0]; let sum = 0;
    if (sharp) { sum = 1; for (let c = 0; c < depth; c += 1) totals[c] = values[from[least] * depth + c]; }
    else {
      const spread = Float32Array.from(costs.subarray(0, n)).sort()[Math.floor(n * 0.75)] + 1;
      for (let i = 0; i < n; i += 1) {
        const weight = Math.exp(-(costs[i] - costs[least]) * 2 / spread); sum += weight;
        for (let c = 0; c < depth; c += 1) totals[c] += weight * values[from[i] * depth + c];
      }
    }
    next.push(at, ...totals.map((v) => v / sum));
  }
  for (let i = 0; i < next.length; i += depth + 1) for (let c = 0; c < depth; c += 1) {
    const to = next[i] * depth + c; change += Math.abs(values[to] - next[i + 1 + c]); values[to] = next[i + 1 + c];
  }
  return change / (next.length || 1);
}

// The photo from full size down to the size where the search starts, with the hole marked.
export function createLevels(pixels, marked, w, h, smallest) {
  state = 12345;
  const first = { w, h, values: new Float32Array(w * h * depth), hole: Uint8Array.from(marked, (v) => v ? 1 : 0) };
  for (let i = 0; i < w * h; i += 1) for (let c = 0; c < 3; c += 1) first.values[i * depth + c] = pixels[4 * i + c];
  addTexture(first);
  const levels = [first];
  while (Math.min(levels.at(-1).w, levels.at(-1).h) >= smallest && levels.length < 7) {
    const next = halve(levels.at(-1)); if (!prepare(next).sources.length) break; levels.push(next);
  }
  return levels;
}

// Fill the hole from the coarsest level to the one numbered `last`, and return that level with the place that each patch
// was copied from. Null when there is nothing to copy from. `roundsAt` says how often to repeat on a level.
// `guess` can hold a rough picture of the whole, `side`×`side` RGB values, to start from.
export function findMatches(levels, { last = 0, guess = null, roundsAt, sharp = false }) {
  let match = null, before = null;
  for (let n = levels.length - 1; n >= last; n -= 1) {
    const level = prepare(levels[n]), { targets, sources, source } = level;
    if (!sources.length) return null;
    const now = new Int32Array(level.w * level.h).fill(-1), cost = new Float32Array(level.w * level.h);
    for (const at of targets) {
      let to = -1;
      if (match) {
        const x = at % level.w, y = Math.floor(at / level.w), at2 = Math.min(before.h - 1, y >> 1) * before.w + Math.min(before.w - 1, x >> 1), m = match[at2];
        if (m >= 0) { const X = 2 * (m % before.w) + (x & 1), Y = 2 * Math.floor(m / before.w) + (y & 1); if (X < level.w && Y < level.h && source[Y * level.w + X]) to = Y * level.w + X; }
      }
      now[at] = to >= 0 ? to : sources[Math.floor(random() * sources.length)];
    }
    if (!match) { spreadInward(level); if (guess) follow(level, guess, 1); } else { cost.fill(1); rebuild(level, now, cost, false); }
    const rounds = roundsAt(n);
    for (let i = 0; i < rounds; i += 1) {
      search(level, now, cost, i ? 2 : 4);
      const pull = guess && n >= levels.length - 2 ? 0.5 * (1 - i / rounds) : 0;
      if (rebuild(level, now, cost, sharp && i === rounds - 1 && n === 0) < 0.4 && n) break;
      if (pull) follow(level, guess, pull);
    }
    match = now; before = level;
  }
  return { level: before, match };
}

// `pixels` is RGBA, and `marked` has one byte a pixel. Changes the marked pixels. False when there is nothing to copy from.
export function patchFill(pixels, marked, w, h) {
  const levels = createLevels(pixels, marked, w, h, 48);
  if (!findMatches(levels, { roundsAt: (n) => n === 0 ? 3 : n === 1 ? 5 : 14, sharp: true })) return false;
  const [{ values, hole }] = levels;
  for (let i = 0; i < w * h; i += 1) if (hole[i]) for (let c = 0; c < 3; c += 1) pixels[4 * i + c] = values[i * depth + c];
  return true;
}

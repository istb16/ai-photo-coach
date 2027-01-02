import { createLevels, depth, distance, findMatches, prepare, random } from "./patch-fill.js";
import { createGraph } from "./smallest-cut.js";

// Fill a large marked place with whole pieces of the photo, so that tiles, walls and grass stay sharp and in line.
//
// Each piece is the photo moved by one offset. Good offsets are those that small patches of the hole find, and those at
// which the rest of the photo repeats itself (He and Sun, "Statistics of Patch Offsets for Image Completion"). Cuts through
// the places where two pieces look alike decide which piece goes where, and the steps in light that stay are evened out.
const block = 3; // pieces are made of squares of this many pixels
const mostOffsets = 100;
const ringWidth = 3;
const bandWidth = 40;
const guessWeight = 0.2;
const seamWeight = 2;
const impossible = 1e5;
// A larger step at the edge of the hole is the outline of something, not a difference in light.
const largestStep = 18;
const mostEvening = 25;

// Collect offsets into cells of 2×2 and take those with the most votes that are not close to one taken before.
function takeOffsets(taken, votes, scale, count) {
  const cells = new Map();
  for (const [dx, dy] of votes) {
    const key = `${Math.round(dx / 2)},${Math.round(dy / 2)}`;
    const cell = cells.get(key) ?? [0, 0, 0];
    cells.set(key, [cell[0] + 1, cell[1] + dx, cell[2] + dy]);
  }
  let added = 0;
  for (const [votesHere, sumX, sumY] of [...cells.values()].sort((a, b) => b[0] - a[0])) {
    const [dx, dy] = [Math.round(sumX / votesHere) * scale, Math.round(sumY / votesHere) * scale];
    if (taken.some(([x, y]) => Math.abs(x - dx) + Math.abs(y - dy) <= 2 * scale)) continue;
    taken.push([dx, dy]);
    added += 1;
    if (added === count) return;
  }
}

// How far away the patch lies that is most like each known patch, leaving out its own surroundings.
function findRepeats(level) {
  const { w, h, source, sources } = prepare(level);
  const far = Math.max(6, Math.max(w, h) / 12);
  const match = new Int32Array(w * h).fill(-1);
  const cost = new Float32Array(w * h).fill(Infinity);
  for (const at of sources) match[at] = sources[Math.floor(random() * sources.length)];
  for (let round = 0; round < 4; round += 1) {
    const step = round % 2 ? -1 : 1;
    for (let n = 0; n < sources.length; n += 1) {
      const at = sources[step > 0 ? n : sources.length - 1 - n];
      const x = at % w;
      const y = (at - x) / w;
      const attempt = (X, Y) => {
        const to = Y * w + X;
        if (X < 0 || Y < 0 || X >= w || Y >= h || !source[to] || Math.hypot(x - X, y - Y) <= far) return;
        const found = distance(level, at, to, cost[at]);
        if (found < cost[at]) [cost[at], match[at]] = [found, to];
      };
      const beside = match[at - step];
      if (cost[at - step] < Infinity) attempt(beside % w + step, Math.floor(beside / w));
      const above = match[at - step * w];
      if (cost[at - step * w] < Infinity) attempt(above % w, Math.floor(above / w) + step);
      for (let size = Math.max(w, h); size >= 1; size /= 2) {
        const best = match[at];
        attempt(Math.round(best % w + (2 * random() - 1) * size), Math.round(Math.floor(best / w) + (2 * random() - 1) * size));
      }
    }
  }
  return sources.filter((at) => cost[at] < Infinity).map((at) => [match[at] % w - at % w, Math.floor(match[at] / w) - Math.floor(at / w)]);
}

// `pixels` is RGBA, and `marked` has one byte a pixel. Changes the marked pixels, and returns where each of them came from
// and how its light was evened out, for `copySharp`. Null when there is nothing to copy from. `guess` holds a rough picture of the whole, `side`×`side` RGB values.
export function pieceFill(pixels, marked, w, h, guess) {
  const levels = createLevels(pixels, marked, w, h, 112);
  const last = levels.length > 2 ? 1 : 0;
  const found = findMatches(levels, { last, guess, roundsAt: (n) => n === last ? 4 : 10 });
  if (!found) return null;
  const { hole } = levels[0];

  const difference = (a, b) => Math.abs(pixels[4 * a] - pixels[4 * b]) + Math.abs(pixels[4 * a + 1] - pixels[4 * b + 1])
    + Math.abs(pixels[4 * a + 2] - pixels[4 * b + 2]);
  // The known pixel at an offset from a place, or -1.
  const moved = (x, y, [dx, dy]) => {
    const [X, Y] = [x + dx, y + dy];
    return X < 0 || Y < 0 || X >= w || Y >= h || hole[Y * w + X] ? -1 : Y * w + X;
  };

  const offsets = [];
  const { level, match } = found;
  const marks = Array.from(level.targets).filter((at) => level.hole[at]);
  takeOffsets(offsets, marks.map((at) => [match[at] % level.w - at % level.w, Math.floor(match[at] / level.w) - Math.floor(at / level.w)]),
    2 ** last, mostOffsets * 0.6);
  const coarse = Math.min(levels.length - 1, last + 1);
  takeOffsets(offsets, findRepeats(levels[coarse]), 2 ** coarse, mostOffsets * 0.4);

  // They come from smaller copies of the photo. Move each to where the surroundings of the hole fit best.
  const band = [];
  const away = new Uint16Array(w * h);
  const nearer = (at, other) => { away[at] = Math.min(away[at], away[other] + 1); };
  for (let at = 0; at < w * h; at += 1) {
    away[at] = hole[at] ? 0 : 60000;
    if (at % w) nearer(at, at - 1);
    if (at >= w) nearer(at, at - w);
  }
  for (let at = w * h - 1; at >= 0; at -= 1) {
    if (at % w < w - 1) nearer(at, at + 1);
    if (at < w * (h - 1)) nearer(at, at + w);
    if (away[at] && away[at] <= bandWidth && (at % w + 3 * Math.floor(at / w)) % 5 === 0) band.push(at);
  }
  const misfit = (offset) => {
    let sum = 0;
    let count = 0;
    for (const at of band) {
      const from = moved(at % w, Math.floor(at / w), offset);
      if (from < 0) continue;
      sum += Math.min(90, difference(at, from));
      count += 1;
    }
    return count < band.length * 0.15 ? Infinity : sum / count;
  };
  const aligned = new Map();
  for (const offset of offsets) {
    let best = offset;
    let least = misfit(offset);
    for (const step of [2, 1]) {
      const [x, y] = best;
      for (const dx of [-step, 0, step]) {
        for (const dy of [-step, 0, step]) {
          const value = misfit([x + dx, y + dy]);
          if (value < least) [best, least] = [[x + dx, y + dy], value];
        }
      }
    }
    aligned.set(best.join(), best);
  }
  const moves = [...aligned.values()];

  // The squares of the hole, and what each offset costs there: distance from the guess, and from the known pixels beside.
  const columns = Math.ceil(w / block);
  const rows = Math.ceil(h / block);
  const numbers = new Int32Array(columns * rows).fill(-1);
  const squares = [];
  for (let at = 0; at < w * h; at += 1) {
    const square = Math.floor(at / w / block) * columns + Math.floor(at % w / block);
    if (!hole[at] || numbers[square] >= 0) continue;
    numbers[square] = squares.length;
    squares.push(square);
  }
  const cells = Int32Array.from({ length: w * h }, (_, at) => 3 * (Math.min(guess.side - 1, Math.floor(Math.floor(at / w) * guess.side / h)) * guess.side
    + Math.min(guess.side - 1, Math.floor(at % w * guess.side / w))));
  const rough = guess.values;
  const own = new Float32Array(squares.length * moves.length);
  squares.forEach((square, n) => {
    const left = square % columns * block;
    const top = Math.floor(square / columns) * block;
    moves.forEach((offset, k) => {
      let cost = 0;
      for (let y = Math.max(0, top - ringWidth); y < Math.min(h, top + block + ringWidth); y += 1) {
        for (let x = Math.max(0, left - ringWidth); x < Math.min(w, left + block + ringWidth); x += 1) {
          const at = y * w + x;
          const from = moved(x, y, offset);
          if (!hole[at]) {
            if (from >= 0) cost += 0.5 * difference(at, from);
          } else if (x >= left && y >= top && x < left + block && y < top + block) {
            if (from < 0) { cost += impossible; continue; }
            const [a, b] = [cells[at], cells[from]];
            cost += guessWeight * Math.min(200, Math.abs(rough[a] - rough[b]) + Math.abs(rough[a + 1] - rough[b + 1]) + Math.abs(rough[a + 2] - rough[b + 2]));
          }
        }
      }
      own[n * moves.length + k] = cost;
    });
  });

  // What a seam between two neighboring squares costs when they come from different offsets.
  const seam = ({ x, y, isBelow }, first, second) => {
    if (first === second) return 0;
    let cost = 0;
    for (let along = 0; along < block; along += 1) {
      for (let across = -1; across < 1; across += 1) {
        const X = isBelow ? x * block + along : (x + 1) * block + across;
        const Y = isBelow ? (y + 1) * block + across : y * block + along;
        if (X >= w || Y >= h) continue;
        const [a, b] = [moved(X, Y, moves[first]), moved(X, Y, moves[second])];
        cost += a < 0 || b < 0 ? 300 : difference(a, b) + 2;
      }
    }
    return cost * seamWeight;
  };
  const pairs = [];
  squares.forEach((square, n) => {
    const [x, y] = [square % columns, Math.floor(square / columns)];
    if (x + 1 < columns && numbers[square + 1] >= 0) pairs.push({ n, m: numbers[square + 1], x, y, isBelow: false });
    if (y + 1 < rows && numbers[square + columns] >= 0) pairs.push({ n, m: numbers[square + columns], x, y, isBelow: true });
  });

  // Start from the best offset of each square, then offer one offset after the other to all of them at once. The smallest
  // cut finds the squares that should take it.
  const choice = Int32Array.from(squares, (_, n) => {
    let best = 0;
    for (let k = 1; k < moves.length; k += 1) if (own[n * moves.length + k] < own[n * moves.length + best]) best = k;
    return best;
  });
  const graph = createGraph(squares.length, squares.length + pairs.length);
  const seams = pairs.map((pair) => seam(pair, choice[pair.n], choice[pair.m]));
  for (let round = 0; round < 2; round += 1) {
    for (let k = 0; k < moves.length; k += 1) {
      const change = Float64Array.from(squares, (_, n) => own[n * moves.length + k] - own[n * moves.length + choice[n]]);
      graph.clear();
      pairs.forEach((pair, i) => {
        const onlySecond = seam(pair, choice[pair.n], k);
        const onlyFirst = seam(pair, k, choice[pair.m]);
        change[pair.n] += onlyFirst - seams[i];
        change[pair.m] -= onlyFirst;
        const cost = onlySecond + onlyFirst - seams[i];
        if (cost > 0) graph.add(pair.n, pair.m, cost);
      });
      change.forEach((value, n) => {
        if (value > 0) graph.addStart(n, value);
        else if (value < 0) graph.addEnd(n, -value);
      });
      graph.cut();
      let hasChanged = false;
      for (let n = 0; n < squares.length; n += 1) {
        if (graph.isStart(n) || choice[n] === k) continue;
        choice[n] = k;
        hasChanged = true;
      }
      if (hasChanged) pairs.forEach((pair, i) => { seams[i] = seam(pair, choice[pair.n], choice[pair.m]); });
    }
  }

  return copyPieces(pixels, w, h, hole, (at) => {
    const [x, y] = [at % w, Math.floor(at / w)];
    return moves[choice[numbers[Math.floor(y / block) * columns + Math.floor(x / block)]]];
  }, moved, (at, channel) => rough[cells[at] + channel]);
}

// Copy the pieces, and spread the steps in light between them over the hole (Poisson blending).
function copyPieces(pixels, w, h, hole, offsetAt, moved, roughAt) {
  const inside = [];
  for (let at = 0; at < w * h; at += 1) if (hole[at]) inside.push(at);
  const values = new Float32Array(w * h * 3);
  for (let at = 0; at < w * h; at += 1) for (let c = 0; c < 3; c += 1) values[3 * at + c] = pixels[4 * at + c];
  const offsets = new Map(inside.map((at) => [at, offsetAt(at)]));
  const colorAt = (at, offset, c) => {
    const from = moved(at % w, Math.floor(at / w), offset);
    return from < 0 ? NaN : pixels[4 * from + c];
  };
  const sides = [-1, 1, -w, w];
  const exists = (at, side) => [at % w > 0, at % w < w - 1, at >= w, at < w * (h - 1)][side];
  // What a pixel should differ from the sum of its neighbors, and which of them count.
  const wanted = new Float32Array(inside.length * 3);
  const counted = new Uint8Array(inside.length);
  const counts = new Uint8Array(inside.length);
  inside.forEach((at, i) => {
    const offset = offsets.get(at);
    sides.forEach((step, side) => {
      if (!exists(at, side)) return;
      const beside = at + step;
      const other = offsets.get(beside);
      if (!other) {
        const largest = Math.max(...[0, 1, 2].map((c) => Math.abs(pixels[4 * beside + c] - colorAt(beside, offset, c))));
        if (!(largest < largestStep)) return;
      }
      counted[i] |= 1 << side;
      counts[i] += 1;
      for (let c = 0; c < 3; c += 1) {
        let slope = colorAt(at, offset, c) - colorAt(beside, offset, c);
        if (other && other !== offset) {
          const theirs = colorAt(at, other, c) - colorAt(beside, other, c);
          if (!Number.isNaN(theirs)) slope = (slope + theirs) / 2;
        }
        if (!Number.isNaN(slope)) wanted[3 * i + c] += slope;
      }
    });
  });
  const copied = new Float32Array(inside.length * 3);
  inside.forEach((at, i) => {
    for (let c = 0; c < 3; c += 1) {
      const color = colorAt(at, offsets.get(at), c);
      copied[3 * i + c] = values[3 * at + c] = Number.isNaN(color) ? roughAt(at, c) : color;
    }
  });
  for (let round = 0; round < 400; round += 1) {
    for (let i = 0; i < inside.length; i += 1) {
      if (!counts[i]) continue;
      const at = inside[i];
      const use = counted[i];
      for (let c = 0; c < 3; c += 1) {
        let sum = wanted[3 * i + c];
        if (use & 1) sum += values[3 * (at - 1) + c];
        if (use & 2) sum += values[3 * (at + 1) + c];
        if (use & 4) sum += values[3 * (at - w) + c];
        if (use & 8) sum += values[3 * (at + w) + c];
        values[3 * at + c] += 1.9 * (sum / counts[i] - values[3 * at + c]);
      }
    }
  }
  // Offsets of 0 stand for places without a source.
  const pieces = { offsets: new Int16Array(w * h * 2), light: new Float32Array(w * h * 3) };
  inside.forEach((at, i) => {
    const offset = offsets.get(at);
    if (moved(at % w, Math.floor(at / w), offset) >= 0) pieces.offsets.set(offset, 2 * at);
    for (let c = 0; c < 3; c += 1) {
      const light = Math.max(-mostEvening, Math.min(mostEvening, values[3 * at + c] - copied[3 * i + c]));
      pieces.light[3 * at + c] = light;
      pixels[4 * at + c] = copied[3 * i + c] + light;
    }
  });
  return pieces;
}

// Copy the same pieces again in a larger picture of the same place, so that the filled part is as fine as its surroundings.
// `large` has the pixels to change, and `small` is what `pieceFill` worked on.
export function copySharp(large, small, marked, { offsets, light }) {
  const { width: w, height: h } = small;
  const { width: W, height: H, pixels } = large;
  const source = pixels.slice();
  const [across, down] = [W / w, H / h];
  const cellAt = (x, y) => Math.max(0, Math.min(h - 1, Math.floor(y))) * w + Math.max(0, Math.min(w - 1, Math.floor(x)));
  const color = [0, 0, 0];
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const [left, top] = [(x + 0.5) / across, (y + 0.5) / down];
      if (!marked[cellAt(left, top)]) continue;
      color.fill(0);
      let weights = 0;
      // Four places around the pixel: they belong to different pieces only along a seam, and soften it there.
      for (let corner = 0; corner < 4; corner += 1) {
        const [besideX, besideY] = [left + (corner % 2 ? 0.25 : -0.25), top + (corner > 1 ? 0.25 : -0.25)];
        const cell = cellAt(besideX, besideY);
        if (!marked[cell]) continue;
        const X = Math.round(x + offsets[2 * cell] * across);
        const Y = Math.round(y + offsets[2 * cell + 1] * down);
        weights += 1;
        if (X < 0 || Y < 0 || X >= W || Y >= H || marked[cellAt((X + 0.5) / across, (Y + 0.5) / down)]) {
          for (let c = 0; c < 3; c += 1) color[c] += small.pixels[4 * cell + c];
          continue;
        }
        for (let c = 0; c < 3; c += 1) color[c] += source[4 * (Y * W + X) + c] + lightAt(besideX, besideY, c);
      }
      for (let c = 0; c < 3; c += 1) if (weights) pixels[4 * (y * W + x) + c] = color[c] / weights;
    }
  }

  // Between the middles of the four nearest marked pixels.
  function lightAt(x, y, c) {
    const [first, upper] = [Math.floor(x - 0.5), Math.floor(y - 0.5)];
    const [shareX, shareY] = [x - 0.5 - first, y - 0.5 - upper];
    let sum = 0;
    let weights = 0;
    for (let corner = 0; corner < 4; corner += 1) {
      const cell = cellAt(first + corner % 2, upper + (corner >> 1));
      const weight = (corner % 2 ? shareX : 1 - shareX) * (corner > 1 ? shareY : 1 - shareY);
      if (!marked[cell]) continue;
      sum += light[3 * cell + c] * weight;
      weights += weight;
    }
    return weights ? sum / weights : 0;
  }
}

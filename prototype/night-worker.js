"use strict";

// Merge a short burst of camera frames into one photo with less noise.
// Each frame is aligned to a reference frame with an affine warp. Parts that still differ by more
// than the measured noise, such as moving subjects, keep only the reference picture.
// Frames are {width, height, data} with data as RGBA bytes.
const noiseSteps = 32; // brightness steps of the noise estimate

// Half-size brightness and a red-blue difference, averaged over 2x2 pixels.
function halfSize({ width, height, data }) {
  const w = width >> 1;
  const h = height >> 1;
  const luma = new Float32Array(w * h);
  const chroma = new Float32Array(w * h);
  const row = width * 4;
  for (let y = 0, k = 0; y < h; y += 1) {
    for (let x = 0, i = y * 2 * row; x < w; x += 1, i += 8, k += 1) {
      const j = i + row;
      const r = data[i] + data[i + 4] + data[j] + data[j + 4];
      const g = data[i + 1] + data[i + 5] + data[j + 1] + data[j + 5];
      const b = data[i + 2] + data[i + 6] + data[j + 2] + data[j + 6];
      luma[k] = (r * 0.299 + g * 0.587 + b * 0.114) / 4;
      chroma[k] = (r - b) / 4;
    }
  }
  return { w, h, luma, chroma };
}

// 3x3 box average with repeated edges.
function blur(source, w, h) {
  const across = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const o = y * w;
    for (let x = 0; x < w; x += 1) {
      across[o + x] = (source[o + (x ? x - 1 : 0)] + source[o + x] + source[o + (x < w - 1 ? x + 1 : x)]) / 3;
    }
  }
  for (let y = 0; y < h; y += 1) {
    const a = (y ? y - 1 : 0) * w;
    const b = y * w;
    const c = (y < h - 1 ? y + 1 : y) * w;
    for (let x = 0; x < w; x += 1) out[b + x] = (across[a + x] + across[b + x] + across[c + x]) / 3;
  }
  return out;
}

function shrink({ w, h, luma }) {
  const nw = w >> 1;
  const nh = h >> 1;
  const out = new Float32Array(nw * nh);
  for (let y = 0; y < nh; y += 1) {
    for (let x = 0; x < nw; x += 1) {
      const i = 2 * (y * w + x);
      out[y * nw + x] = (luma[i] + luma[i + 1] + luma[i + w] + luma[i + w + 1]) / 4;
    }
  }
  return { w: nw, h: nh, luma: out };
}

function pyramid(half) {
  const levels = [{ w: half.w, h: half.h, luma: blur(half.luma, half.w, half.h) }];
  while (Math.min(levels.at(-1).w, levels.at(-1).h) >= 80) levels.push(shrink(levels.at(-1)));
  return levels;
}

function solve(matrix, vector) {
  const n = vector.length;
  for (let c = 0; c < n; c += 1) {
    let pivot = c;
    for (let r = c + 1; r < n; r += 1) if (Math.abs(matrix[r][c]) > Math.abs(matrix[pivot][c])) pivot = r;
    if (Math.abs(matrix[pivot][c]) < 1e-9) return null;
    [matrix[c], matrix[pivot]] = [matrix[pivot], matrix[c]];
    [vector[c], vector[pivot]] = [vector[pivot], vector[c]];
    for (let r = c + 1; r < n; r += 1) {
      const f = matrix[r][c] / matrix[c][c];
      for (let k = c; k < n; k += 1) matrix[r][k] -= f * matrix[c][k];
      vector[r] -= f * vector[c];
    }
  }
  for (let c = n - 1; c >= 0; c -= 1) {
    for (let k = c + 1; k < n; k += 1) vector[c] -= matrix[c][k] * vector[k];
    vector[c] /= matrix[c][c];
  }
  return vector;
}

// Best whole-pixel shift at the smallest level.
function coarseShift(ref, frame) {
  const { w, h } = ref;
  const reach = Math.max(4, Math.round(Math.min(w, h) * 0.12));
  let best = { cost: Infinity, dx: 0, dy: 0 };
  for (let dy = -reach; dy <= reach; dy += 1) {
    for (let dx = -reach; dx <= reach; dx += 1) {
      let cost = 0;
      for (let y = reach; y < h - reach; y += 1) {
        const a = y * w;
        const b = (y + dy) * w + dx;
        for (let x = reach; x < w - reach; x += 1) cost += Math.min(30, Math.abs(ref.luma[a + x] - frame.luma[b + x]));
      }
      cost *= 1 + 0.0005 * (Math.abs(dx) + Math.abs(dy));
      if (cost < best.cost) best = { cost, dx, dy };
    }
  }
  return best;
}

// Refine the warp and the brightness change with robust Gauss-Newton steps, from coarse to fine.
// The warp maps a reference point (u, v), measured from the centre in units of half the width,
// to a frame point displaced by (p0 + p1 u + p2 v, p3 + p4 u + p5 v) in the same units.
function align(refLevels, frameLevels) {
  const last = refLevels.length - 1;
  const start = coarseShift(refLevels[last], frameLevels[last]);
  const p = [2 * start.dx / refLevels[last].w, 0, 0, 2 * start.dy / refLevels[last].w, 0, 0];
  let gain = 1;
  let bias = 0;
  for (let level = last; level >= 0; level -= 1) {
    const { w, h, luma: ref } = refLevels[level];
    const { luma: frame } = frameLevels[level];
    const scale = w / 2;
    const step = Math.max(1, Math.round(Math.sqrt(w * h / 30000)));
    for (let round = 0; round < (level === last ? 12 : 5); round += 1) {
      const a = Array.from({ length: 8 }, () => new Float64Array(8));
      // The same sums in one array, which is much faster to add to.
      const sums = new Float64Array(64);
      const b = new Float64Array(8);
      const j = new Float64Array(8);
      for (let y = 2; y < h - 2; y += step) {
        const v = (y - h / 2) / scale;
        for (let x = 2; x < w - 2; x += step) {
          const u = (x - w / 2) / scale;
          const fx = x + scale * (p[0] + p[1] * u + p[2] * v);
          const fy = y + scale * (p[3] + p[4] * u + p[5] * v);
          const ix = Math.floor(fx);
          const iy = Math.floor(fy);
          if (ix < 0 || iy < 0 || ix >= w - 1 || iy >= h - 1) continue;
          const o = y * w + x;
          const tx = fx - ix;
          const ty = fy - iy;
          const k = iy * w + ix;
          const value = (frame[k] * (1 - tx) + frame[k + 1] * tx) * (1 - ty)
            + (frame[k + w] * (1 - tx) + frame[k + w + 1] * tx) * ty;
          const gx = (ref[o + 1] - ref[o - 1]) / 2 * scale;
          const gy = (ref[o + w] - ref[o - w]) / 2 * scale;
          const error = ref[o] - (gain * value + bias);
          const weight = 1 / (1 + (error / 6) ** 2) ** 2;
          j[0] = gx; j[1] = gx * u; j[2] = gx * v;
          j[3] = gy; j[4] = gy * u; j[5] = gy * v;
          j[6] = value; j[7] = 1;
          for (let r = 0; r < 8; r += 1) {
            const weighted = weight * j[r];
            b[r] += weighted * error;
            for (let c = r; c < 8; c += 1) sums[r * 8 + c] += weighted * j[c];
          }
        }
      }
      for (let r = 0; r < 8; r += 1) for (let c = 0; c < 8; c += 1) a[r][c] = sums[Math.min(r, c) * 8 + Math.max(r, c)];
      // Small priors keep flat pictures from drifting into shear or zoom.
      for (const r of [1, 2, 4, 5]) a[r][r] += 1 + a[r][r] * 0.001;
      a[0][0] += 1; a[3][3] += 1; a[7][7] += 1;
      a[6][6] += 100;
      const change = solve(a, b);
      if (!change) break;
      for (let r = 0; r < 6; r += 1) p[r] += change[r];
      gain = Math.min(1.5, Math.max(0.67, gain + change[6]));
      bias += change[7];
      if (Math.hypot(change[0], change[3]) * scale < 0.01) break;
    }
  }
  const plausible = Math.hypot(p[0], p[3]) < 0.4 && Math.max(...[1, 2, 4, 5].map((r) => Math.abs(p[r]))) < 0.12;
  return { p, gain, bias, plausible };
}

function warpHalf({ w, h, luma, chroma }, { p, gain, bias }) {
  const outL = new Float32Array(w * h).fill(NaN);
  const outC = new Float32Array(w * h);
  const s = w / 2;
  for (let y = 0; y < h; y += 1) {
    const v = (y - h / 2) / s;
    for (let x = 0; x < w; x += 1) {
      const u = (x - w / 2) / s;
      const fx = x + s * (p[0] + p[1] * u + p[2] * v);
      const fy = y + s * (p[3] + p[4] * u + p[5] * v);
      const ix = Math.floor(fx);
      const iy = Math.floor(fy);
      if (ix < 0 || iy < 0 || ix >= w - 1 || iy >= h - 1) continue;
      const tx = fx - ix;
      const ty = fy - iy;
      const k = iy * w + ix;
      const wa = (1 - tx) * (1 - ty);
      const wb = tx * (1 - ty);
      const wc = (1 - tx) * ty;
      const wd = tx * ty;
      const o = y * w + x;
      outL[o] = gain * (luma[k] * wa + luma[k + 1] * wb + luma[k + w] * wc + luma[k + w + 1] * wd) + bias;
      outC[o] = gain * (chroma[k] * wa + chroma[k + 1] * wb + chroma[k + w] * wc + chroma[k + w + 1] * wd);
    }
  }
  return { luma: outL, chroma: outC };
}

// Typical difference per brightness step. The median ignores a moving subject in part of the step.
function noiseLevels(difference, brightness, previous) {
  const stepAt = (i) => Math.min(noiseSteps - 1, brightness[i] * noiseSteps >> 8);
  const counts = new Uint32Array(noiseSteps);
  for (let i = 0; i < difference.length; i += 5) if (!Number.isNaN(difference[i])) counts[stepAt(i)] += 1;
  // Typed arrays sort numbers several times faster than plain ones.
  const bins = Array.from(counts, (count) => new Float32Array(count));
  for (let i = 0; i < difference.length; i += 5) {
    if (!Number.isNaN(difference[i])) bins[stepAt(i)][counts[stepAt(i)] -= 1] = Math.abs(difference[i]);
  }
  const found = bins.map((values) => {
    if (values.length < 200) return NaN;
    values.sort();
    return Math.max(0.35, values[values.length >> 1] * 1.4826);
  });
  // Fill the empty steps from the nearest measured one, then keep the quietest frame's value.
  return Float32Array.from(found, (value, i) => {
    let level = value;
    for (let d = 1; Number.isNaN(level) && d < noiseSteps; d += 1) {
      level = [found[i - d], found[i + d]].find((near) => near > 0) ?? NaN;
    }
    if (Number.isNaN(level)) level = 1;
    return previous ? Math.min(previous[i] * 1.15, level) : level;
  });
}

// The lowest value in every 3x3 area.
function lowest(source, w, h) {
  const across = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const o = y * w;
    for (let x = 0; x < w; x += 1) {
      across[o + x] = Math.min(source[o + (x ? x - 1 : 0)], source[o + x], source[o + (x < w - 1 ? x + 1 : x)]);
    }
  }
  for (let y = 0; y < h; y += 1) {
    const a = (y ? y - 1 : 0) * w;
    const b = y * w;
    const c = (y < h - 1 ? y + 1 : y) * w;
    for (let x = 0; x < w; x += 1) out[b + x] = Math.min(across[a + x], across[b + x], across[c + x]);
  }
  return out;
}

function start(frame) {
  const half = halfSize(frame);
  const count = frame.width * frame.height;
  const sum = new Float32Array(count * 3);
  for (let i = 0, k = 0; i < count * 4; i += 4, k += 3) {
    sum[k] = frame.data[i];
    sum[k + 1] = frame.data[i + 1];
    sum[k + 2] = frame.data[i + 2];
  }
  return {
    width: frame.width, height: frame.height, half,
    levels: pyramid(half),
    luma: blur(half.luma, half.w, half.h), chroma: blur(half.chroma, half.w, half.h),
    sum, total: new Float32Array(count).fill(1),
    lumaNoise: null, chromaNoise: null,
  };
}

function add(state, frame) {
  const { width, height } = state;
  const half = halfSize(frame);
  const { w, h } = half;
  const motion = align(state.levels, pyramid(half));
  if (!motion.plausible) return;

  const warped = warpHalf(half, motion);
  const dl = blur(warped.luma, w, h);
  const dc = blur(warped.chroma, w, h);
  for (let i = 0; i < dl.length; i += 1) {
    dl[i] -= state.luma[i];
    dc[i] -= state.chroma[i];
  }
  state.lumaNoise = noiseLevels(dl, state.luma, state.lumaNoise);
  state.chromaNoise = noiseLevels(dc, state.luma, state.chromaNoise);
  const raw = new Float32Array(w * h);
  for (let i = 0; i < raw.length; i += 1) {
    const bin = Math.min(noiseSteps - 1, Math.max(0, state.luma[i] * noiseSteps >> 8));
    const d = Math.max(Math.abs(dl[i]) / state.lumaNoise[bin], Math.abs(dc[i]) / state.chromaNoise[bin]);
    raw[i] = d === d ? Math.min(1, Math.max(0, (4 - d) / 1.8)) : 0;
  }
  // A pixel near a clear change is not trusted either, which removes thin ghost outlines.
  const trust = blur(lowest(raw, w, h), w, h);

  const { p, gain, bias } = motion;
  const { data } = frame;
  const { sum, total } = state;
  const s = width / 2;
  const row = width * 4;
  for (let y = 0; y < height; y += 1) {
    const v = (y + 0.5 - height / 2) / s;
    const my = Math.min(h - 1, y >> 1) * w;
    for (let x = 0; x < width; x += 1) {
      const weight = trust[my + Math.min(w - 1, x >> 1)];
      if (weight < 0.02) continue;
      const u = (x + 0.5 - width / 2) / s;
      const fx = x + s * (p[0] + p[1] * u + p[2] * v);
      const fy = y + s * (p[3] + p[4] * u + p[5] * v);
      const ix = Math.floor(fx);
      const iy = Math.floor(fy);
      if (ix < 0 || iy < 0 || ix >= width - 1 || iy >= height - 1) continue;
      const tx = fx - ix;
      const ty = fy - iy;
      const i = iy * row + ix * 4;
      const wa = (1 - tx) * (1 - ty) * weight * gain;
      const wb = tx * (1 - ty) * weight * gain;
      const wc = (1 - tx) * ty * weight * gain;
      const wd = tx * ty * weight * gain;
      const o = y * width + x;
      const k = o * 3;
      const offset = bias * weight;
      sum[k] += data[i] * wa + data[i + 4] * wb + data[i + row] * wc + data[i + row + 4] * wd + offset;
      sum[k + 1] += data[i + 1] * wa + data[i + 5] * wb + data[i + row + 1] * wc + data[i + row + 5] * wd + offset;
      sum[k + 2] += data[i + 2] * wa + data[i + 6] * wb + data[i + row + 2] * wc + data[i + row + 6] * wd + offset;
      total[o] += weight;
    }
  }
}

function finish({ width, height, sum, total }) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let o = 0; o < total.length; o += 1) {
    data[o * 4] = sum[o * 3] / total[o];
    data[o * 4 + 1] = sum[o * 3 + 1] / total[o];
    data[o * 4 + 2] = sum[o * 3 + 2] / total[o];
    data[o * 4 + 3] = 255;
  }
  return data;
}

// Edge strength after a light blur, for choosing the least shaken frame as the reference.
function sharpness(frame) {
  const half = halfSize(frame);
  const { w, h } = half;
  const smooth = blur(half.luma, w, h);
  let total = 0;
  for (let i = w + 1; i < smooth.length - w - 1; i += 1) total += (smooth[i + 1] - smooth[i - 1]) ** 2 + (smooth[i + w] - smooth[i - w]) ** 2;
  return total / smooth.length;
}

function merge(frames) {
  // The least shaken of the first frames is the reference, so the photo stays close to the shutter press.
  const candidates = frames.slice(0, 3).map(sharpness);
  const [reference] = frames.splice(candidates.indexOf(Math.max(...candidates)), 1);
  const state = start(reference);
  // Release each frame after use to keep memory low.
  while (frames.length) add(state, frames.shift());
  return finish(state);
}

self.addEventListener("message", ({ data: { width, height, buffers } }) => {
  const data = merge(buffers.map((buffer) => ({ width, height, data: new Uint8ClampedArray(buffer) })));
  self.postMessage(data.buffer, [data.buffer]);
});

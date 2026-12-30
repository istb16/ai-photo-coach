"use strict";

// Blur what is behind the subject, as a lens with a wide aperture would. The outline model says what the subject is.
const backgroundBlur = (() => {
  const matteCells = 160;
  // The outline follows the edges of a copy this long, from sums over one that is half as long.
  const outlineSide = 1024;
  const widest = 0.03; // reach of the strongest blur, as a share of the longest side
  const reachInCells = 12;
  const largestWork = 1200;
  let kept = null;

  function canvasOf(width, height) {
    const canvas = document.createElement("canvas");
    Object.assign(canvas, { width, height });
    const drawing = canvas.getContext("2d", { colorSpace: "srgb", willReadFrequently: true });
    drawing.imageSmoothingQuality = "high";
    return { canvas, drawing };
  }

  // The frame around everything that stands out, as shares of the area that was looked at. Null when hardly anything does.
  function frameOf(matte) {
    let [left, top, right, bottom, count] = [matteCells, matteCells, 0, 0, 0];
    for (let i = 0; i < matte.length; i += 1) {
      if (matte[i] < 100) continue;
      const x = i % matteCells;
      const y = Math.floor(i / matteCells);
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
      count += 1;
    }
    if (count < matte.length * 0.003) return null;
    return { left: left / matteCells, top: top / matteCells, width: (right - left) / matteCells, height: (bottom - top) / matteCells };
  }

  // How much of one area of the photo the outline fills, and how much of the outline is in there.
  function compareWith(area, matte, [left, top, width, height], size) {
    let [inside, open, outside] = [0, 0, 0];
    for (let i = 0; i < matte.length; i += 1) {
      const x = (left + (i % matteCells + 0.5) / matteCells * width) / size.width - area.left;
      const y = (top + (Math.floor(i / matteCells) + 0.5) / matteCells * height) / size.height - area.top;
      const isInside = x >= 0 && y >= 0 && x <= area.width && y <= area.height;
      if (matte[i] <= 128) open += Number(isInside);
      else if (isInside) inside += 1;
      else outside += 1;
    }
    return { fills: inside / Math.max(1, inside + open), belongs: inside / Math.max(1, inside + outside), share: (inside + outside) / matte.length };
  }

  // The detector may name something at the edge while something else, without a known kind, fills the picture.
  function subjectArea(whole, known, size) {
    if (!known) return frameOf(whole);
    const { belongs, share } = compareWith(known, whole, [0, 0, size.width, size.height], size);
    return belongs < 0.1 && share > 0.03 ? frameOf(whole) : known;
  }

  function closerCrop(area, size) {
    const margin = 0.12 * Math.max(area.width * size.width, area.height * size.height);
    const left = Math.floor(clamp(area.left * size.width - margin, 0, size.width));
    const top = Math.floor(clamp(area.top * size.height - margin, 0, size.height));
    const right = Math.ceil(clamp((area.left + area.width) * size.width + margin, 0, size.width));
    const bottom = Math.ceil(clamp((area.top + area.height) * size.height + margin, 0, size.height));
    return [left, top, right - left, bottom - top];
  }

  // A subject that goes on past the edge of the closer look needs a wider one. Null when none is cut off.
  function widerCrop(matte, [left, top, width, height], size) {
    const isCut = (cell) => Array.from({ length: matteCells }, (_, i) => matte[cell(i)]).filter((value) => value > 128).length > 3;
    const last = matteCells - 1;
    const right = left + width;
    const bottom = top + height;
    const wider = [
      isCut((i) => i * matteCells) ? Math.max(0, left - Math.round(width * 0.35)) : left,
      isCut((i) => i) ? Math.max(0, top - Math.round(height * 0.35)) : top,
      isCut((i) => i * matteCells + last) ? Math.min(size.width, right + Math.round(width * 0.35)) : right,
      isCut((i) => last * matteCells + i) ? Math.min(size.height, bottom + Math.round(height * 0.35)) : bottom,
    ];
    if (wider[0] === left && wider[1] === top && wider[2] === right && wider[3] === bottom) return null;
    return [wider[0], wider[1], wider[2] - wider[0], wider[3] - wider[1]];
  }

  // The model is often unsure in the middle of plain clothes. Trust the parts around such a spot, but leave a real
  // opening, as in the handle of a cup, where it is sure of the background. A subject often leaves through the bottom.
  function fillUnsure(matte, closedBelow) {
    const count = matte.length;
    const filled = new Uint8Array(count);
    const seen = new Uint8Array(count);
    const queues = Array.from({ length: 256 }, () => []);
    const reach = (cell, level) => {
      if (seen[cell]) return;
      seen[cell] = 1;
      filled[cell] = Math.max(level, matte[cell]);
      queues[filled[cell]].push(cell);
    };
    for (let i = 0; i < matteCells; i += 1) {
      reach(i, 0);
      reach(i * matteCells, 0);
      reach(i * matteCells + matteCells - 1, 0);
      if (!closedBelow) reach(count - 1 - i, 0);
    }
    for (let level = 0; level < 256; level += 1) {
      for (const cell of queues[level]) {
        const x = cell % matteCells;
        if (x > 0) reach(cell - 1, level);
        if (x < matteCells - 1) reach(cell + 1, level);
        if (cell >= matteCells) reach(cell - matteCells, level);
        if (cell < count - matteCells) reach(cell + matteCells, level);
      }
    }
    return matte.map((value, i) => value + (filled[i] - value) * clamp((value - 13) / 50, 0, 1));
  }

  // Draw the model's square result where it belongs in the photo.
  function placeMatte(matte, crop, size, width, height) {
    const square = canvasOf(matteCells, matteCells);
    const pixels = square.drawing.createImageData(matteCells, matteCells);
    for (let i = 0; i < matte.length; i += 1) {
      pixels.data[4 * i] = matte[i];
      pixels.data[4 * i + 3] = 255;
    }
    square.drawing.putImageData(pixels, 0, 0);
    const { drawing } = canvasOf(width, height);
    drawing.fillRect(0, 0, width, height);
    const [across, down] = [width / size.width, height / size.height];
    drawing.drawImage(square.canvas, crop[0] * across, crop[1] * down, crop[2] * across, crop[3] * down);
    return Float32Array.from({ length: width * height }, ((data) => (_, i) => data[4 * i] / 255)(drawing.getImageData(0, 0, width, height).data));
  }

  // Fit the outline to the colors around each pixel (a guided filter), so that it follows the real edges.
  function fitToColors(values, colors, width, height, reach) {
    const count = values.length;
    const average = (cell) => {
      const cells = new Float32Array(count);
      for (let i = 0; i < count; i += 1) cells[i] = cell(i);
      return boxAverage(cells, width, height, reach);
    };
    const [red, green, blue] = colors;
    const [r, g, b, p] = [red, green, blue, values].map((channel) => average((i) => channel[i]));
    const products = [[red, red], [red, green], [red, blue], [green, green], [green, blue], [blue, blue], [red, values], [green, values], [blue, values]]
      .map(([first, second]) => average((i) => first[i] * second[i]));
    const [rr, rg, rb, gg, gb, bb, rp, gp, bp] = products;
    const parts = [0, 1, 2, 3].map(() => new Float32Array(count));
    const smooth = 0.0004;
    for (let i = 0; i < count; i += 1) {
      const a = rr[i] - r[i] * r[i] + smooth;
      const c = rg[i] - r[i] * g[i];
      const d = rb[i] - r[i] * b[i];
      const e = gg[i] - g[i] * g[i] + smooth;
      const f = gb[i] - g[i] * b[i];
      const h = bb[i] - b[i] * b[i] + smooth;
      const x = rp[i] - r[i] * p[i];
      const y = gp[i] - g[i] * p[i];
      const z = bp[i] - b[i] * p[i];
      const [A, B, C] = [e * h - f * f, d * f - c * h, c * f - d * e];
      const whole = a * A + c * B + d * C;
      parts[0][i] = (A * x + B * y + C * z) / whole;
      parts[1][i] = (B * x + (a * h - d * d) * y + (c * d - a * f) * z) / whole;
      parts[2][i] = (C * x + (c * d - a * f) * y + (a * e - c * c) * z) / whole;
      parts[3][i] = p[i] - parts[0][i] * r[i] - parts[1][i] * g[i] - parts[2][i] * b[i];
    }
    return parts.map((part) => boxAverage(part, width, height, reach));
  }

  // The outline of the subject as the opacity of a canvas that covers the whole photo.
  function refine(image, matte, crop, size) {
    const full = canvasOf(...Object.values(limitedSize(size.width, size.height, outlineSide)));
    const { width, height } = full.canvas;
    full.drawing.drawImage(image, 0, 0, width, height);
    const half = canvasOf(Math.ceil(width / 2), Math.ceil(height / 2));
    half.drawing.drawImage(full.canvas, 0, 0, half.canvas.width, half.canvas.height);
    const { width: columns, height: rows } = half.canvas;
    const { data } = half.drawing.getImageData(0, 0, columns, rows);
    const colors = [0, 1, 2].map((channel) => Float32Array.from({ length: columns * rows }, (_, i) => data[4 * i + channel] / 255));
    const cell = Math.max(crop[2] / size.width * columns, crop[3] / size.height * rows) / matteCells;
    const reach = Math.max(2, Math.round(cell * 2.5));
    const values = placeMatte(matte, crop, size, columns, rows);
    const parts = fitToColors(values, colors, columns, rows, reach);
    const pixels = full.drawing.getImageData(0, 0, width, height);
    for (let y = 0, i = 0; y < height; y += 1) {
      const down = clamp((y + 0.5) * rows / height - 0.5, 0, rows - 1);
      const above = Math.floor(down) * columns;
      const below = Math.min(rows - 1, Math.floor(down) + 1) * columns;
      const v = down - Math.floor(down);
      for (let x = 0; x < width; x += 1, i += 4) {
        const across = clamp((x + 0.5) * columns / width - 0.5, 0, columns - 1);
        const left = Math.floor(across);
        const right = Math.min(columns - 1, left + 1);
        const u = across - left;
        const at = (part) => (part[above + left] * (1 - u) + part[above + right] * u) * (1 - v) + (part[below + left] * (1 - u) + part[below + right] * u) * v;
        const value = (at(parts[0]) * pixels.data[i] + at(parts[1]) * pixels.data[i + 1] + at(parts[2]) * pixels.data[i + 2]) / 255 + at(parts[3]);
        // Uncertain areas would show as ghosts, so decide for one side sooner.
        const sure = clamp((value - 0.2) / 0.6, 0, 1);
        pixels.data[i + 3] = 255 * sure * sure * (3 - 2 * sure);
      }
    }
    full.drawing.putImageData(pixels, 0, 0);
    return full.canvas;
  }

  async function outlineIn(image, crop, detector) {
    const matte = await detector.matte(image, crop);
    if (!matte) throw new Error("Outline unavailable");
    return matte;
  }

  // Look closer at one area, and wider again while its subject is cut off. Null when nothing clear is there.
  async function lookAt(image, area, size, detector) {
    let crop = closerCrop(area, size);
    let best = null;
    for (let looks = 0; crop && looks < 3; looks += 1) {
      const matte = await outlineIn(image, crop, detector);
      const { fills } = compareWith(area, matte, crop, size);
      // From further away, the model may lose the subject.
      if (fills < Math.max(0.15, (best?.fills ?? 0) * 0.7)) break;
      best = { matte, crop, fills };
      crop = widerCrop(matte, crop, size);
    }
    return best;
  }

  // The frame around the main subject and everything of the same kind, or null.
  function frameOfSubjects(subjects) {
    const main = mainSubject(subjects, "auto", "auto");
    if (!main) return null;
    const same = [main, ...subjects.filter(({ kind }) => kind === main.kind)];
    const left = Math.min(...same.map((item) => item.left));
    const top = Math.min(...same.map((item) => item.top));
    return {
      left, top, width: Math.max(...same.map((item) => item.left + item.width)) - left,
      height: Math.max(...same.map((item) => item.top + item.height)) - top,
    };
  }

  // The outline of the subject, or null when nothing stands out.
  async function find(image, detector) {
    const size = { width: image.naturalWidth, height: image.naturalHeight };
    const { subjects } = await photoSubjects.find(image, size, { genre: "auto", intent: "auto", point: null }, detector);
    const known = frameOfSubjects(subjects);
    const whole = await outlineIn(image, [0, 0, size.width, size.height], detector);
    const area = subjectArea(whole, known, size);
    const found = area && await lookAt(image, area, size, detector);
    if (!found) return null;
    const { matte, crop } = found;
    return refine(image, fillUnsure(matte, crop[1] + crop[3] >= size.height), crop, size);
  }

  // Average the background over a disc, as a lens does. The subject does not count, so its colors do not leak out.
  function blurBackground(drawing, outline, reach) {
    const { width, height } = drawing.canvas;
    const pixels = drawing.getImageData(0, 0, width, height);
    const { data } = pixels;
    const cover = outline.getImageData(0, 0, width, height).data;
    const span = width + 1;
    const sums = [0, 1, 2, 3].map(() => new Float64Array(span * height));
    for (let y = 0, i = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1, i += 4) {
        const at = y * span + x;
        const open = 1 - cover[i + 3] / 255;
        const weight = (open * open * open + 1e-6) * data[i + 3] / 255;
        sums[3][at + 1] = sums[3][at] + weight;
        // Squares stand in for the amount of light, which keeps small lights bright.
        for (let channel = 0; channel < 3; channel += 1) {
          sums[channel][at + 1] = sums[channel][at] + weight * data[i + channel] * data[i + channel];
        }
      }
    }
    const rows = Math.floor(reach);
    const halves = Array.from({ length: 2 * rows + 1 }, (_, i) => Math.round(Math.sqrt(reach * reach - (i - rows) ** 2)));
    const totals = [0, 1, 2, 3].map(() => new Float64Array(width));
    for (let y = 0; y < height; y += 1) {
      for (const total of totals) total.fill(0);
      for (let i = 0; i < halves.length; i += 1) {
        const row = y + i - rows;
        if (row < 0 || row >= height) continue;
        const half = halves[i];
        for (let channel = 0; channel < 4; channel += 1) {
          const sum = sums[channel];
          const total = totals[channel];
          for (let x = 0; x < width; x += 1) {
            total[x] += sum[row * span + (x + half + 1 < width ? x + half + 1 : width)] - sum[row * span + (x > half ? x - half : 0)];
          }
        }
      }
      for (let x = 0; x < width; x += 1) {
        const i = 4 * (y * width + x);
        const weight = totals[3][x];
        if (!weight) continue;
        for (let channel = 0; channel < 3; channel += 1) data[i + channel] = Math.sqrt(totals[channel][x] / weight);
        data[i + 3] = 255;
      }
    }
    drawing.putImageData(pixels, 0, 0);
  }

  // The blurred background of the photo on the canvas, with an opening where the subject is.
  function layerOver(context, [left, top, width, height], amount, drawOutline) {
    const longest = Math.max(width, height);
    const reach = widest * amount / 100;
    const side = Math.min(longest, largestWork, reachInCells / reach);
    const scale = side / longest;
    const work = canvasOf(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    const mask = canvasOf(context.canvas.width, context.canvas.height);
    drawOutline(mask.drawing);
    const outline = canvasOf(work.canvas.width, work.canvas.height);
    for (const [target, from] of [[work, context.canvas], [outline, mask.canvas]]) {
      target.drawing.drawImage(from, left, top, width, height, 0, 0, target.canvas.width, target.canvas.height);
    }
    blurBackground(work.drawing, outline.drawing, side * reach);
    mask.drawing.globalCompositeOperation = "source-out";
    mask.drawing.drawImage(work.canvas, left, top, width, height);
    return mask.canvas;
  }

  // Blur the photo that is on the canvas. `drawOutline` draws the outline just as the photo was drawn, and `frame` says
  // how that was.
  function draw(context, image, destination, amount, frame, drawOutline) {
    const key = JSON.stringify([context.canvas.width, context.canvas.height, destination, amount, frame]);
    if (kept?.image !== image || kept.key !== key) {
      kept = null;
      kept = { image, key, layer: layerOver(context, destination, amount, drawOutline) };
    }
    context.save();
    context.globalCompositeOperation = "source-atop";
    context.drawImage(kept.layer, 0, 0);
    context.restore();
  }

  function release() {
    kept = null;
  }

  return { find, draw, release };
})();

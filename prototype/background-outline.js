"use strict";

// Find the outline of the main subject of a photo, for keeping it while the rest changes.
const backgroundOutline = (() => {
  const matteCells = 160;
  // The outline follows the edges of a copy this long, from sums over one that is half as long.
  const outlineSide = 1024;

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
    const square = createPixelCanvas(matteCells, matteCells, "high");
    const pixels = square.drawing.createImageData(matteCells, matteCells);
    for (let i = 0; i < matte.length; i += 1) {
      pixels.data[4 * i] = matte[i];
      pixels.data[4 * i + 3] = 255;
    }
    square.drawing.putImageData(pixels, 0, 0);
    const { drawing } = createPixelCanvas(width, height, "high");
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
    const full = createPixelCanvas(...Object.values(limitedSize(size.width, size.height, outlineSide)), "high");
    const { width, height } = full.canvas;
    full.drawing.drawImage(image, 0, 0, width, height);
    const half = createPixelCanvas(Math.ceil(width / 2), Math.ceil(height / 2), "high");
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
        pixels.data[i + 3] = 255 * smoothstep(0.2, 0.8, value);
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

  function frameAround(items) {
    if (!items.length) return null;
    const left = Math.min(...items.map((item) => item.left));
    const top = Math.min(...items.map((item) => item.top));
    return {
      left, top, width: Math.max(...items.map((item) => item.left + item.width)) - left,
      height: Math.max(...items.map((item) => item.top + item.height)) - top,
    };
  }

  // The faces that the photo is about. Small ones beside a large one, or beside another subject, are part of the view.
  async function mainFaces(image, main, size, detector) {
    const across = ({ width }) => width * size.width / Math.max(size.width, size.height);
    const faces = await detector.findFaces(image, [0, 0, size.width, size.height]);
    const largest = Math.max(0, ...faces.map(across));
    if (largest < (main && main.kind !== "person" ? 0.12 : 0.03)) return [];
    return faces.filter((face) => across(face) >= largest * 0.4);
  }

  // The head and the shoulders that go with a face, within the photo.
  function bustOf(face) {
    const left = clamp(face.left - face.width, 0, 1);
    const top = clamp(face.top - face.height * 0.6, 0, 1);
    return {
      left, top, width: clamp(face.left + face.width * 2, 0, 1) - left, height: clamp(face.top + face.height * 2.4, 0, 1) - top,
    };
  }

  // Both outlines in one, over the area of the two. Where only the second one is unsure, it does not count.
  function join(first, second) {
    const [left, top] = [0, 1].map((side) => Math.min(first.crop[side], second.crop[side]));
    const [right, bottom] = [0, 1].map((side) => Math.max(first.crop[side] + first.crop[side + 2], second.crop[side] + second.crop[side + 2]));
    const crop = [left, top, right - left, bottom - top];
    const read = ({ matte, crop: [x, y, width, height] }, i) => {
      const column = Math.floor((left + (i % matteCells + 0.5) / matteCells * crop[2] - x) / width * matteCells);
      const row = Math.floor((top + (Math.floor(i / matteCells) + 0.5) / matteCells * crop[3] - y) / height * matteCells);
      return column < 0 || row < 0 || column >= matteCells || row >= matteCells ? 0 : matte[row * matteCells + column];
    };
    return {
      matte: Uint8ClampedArray.from({ length: matteCells * matteCells }, (_, i) => Math.max(read(first, i), 255 * smoothstep(90, 190, read(second, i)))),
      crop,
    };
  }

  // The people that these faces belong to, or null when they are not clear.
  async function findPeople(image, faces, areas, size, detector) {
    let best = null;
    for (const area of areas) {
      let crop = closerCrop(area, size);
      for (let looks = 0; crop && looks < 3; looks += 1) {
        const matte = await detector.peopleMatte(image, crop);
        if (!matte || !faces.every((face) => compareWith(face, matte, crop, size).fills > 0.6)) break;
        best = { matte, crop };
        crop = widerCrop(matte, crop, size);
      }
      if (best) return best;
    }
    return null;
  }

  // The outline of the subject, or null when nothing stands out.
  async function find(image, detector) {
    const size = { width: image.naturalWidth, height: image.naturalHeight };
    const { subjects } = await photoSubjects.find(image, size, { genre: "auto", intent: "auto", point: null }, detector);
    const main = mainSubject(subjects, "auto", "auto");
    const faces = await mainFaces(image, main, size, detector);
    const known = frameAround([...main ? [main, ...subjects.filter(({ kind }) => kind === main.kind)] : [], ...faces.map(bustOf)]);
    const whole = await outlineIn(image, [0, 0, size.width, size.height], detector);
    const area = subjectArea(whole, known, size);
    const standing = area && await lookAt(image, area, size, detector);
    // What stands out often leaves out dark clothes, or everyone but one person. The model for people works best when
    // they fill the picture, so the area around the faces is the second try.
    const people = faces.length ? await findPeople(image, faces, [known, frameAround(faces.map(bustOf))], size, detector) : null;
    let found = people && standing ? join(people, standing) : people ?? standing;
    // In a group, a closer look at each person adds hands and what they hold.
    for (const face of people && faces.length > 1 ? faces.slice(0, 4) : []) {
      const crop = closerCrop(bustOf(face), size);
      const matte = await detector.peopleMatte(image, crop);
      if (matte) found = join(found, { matte, crop });
    }
    if (!found) return null;
    const { matte, crop } = found;
    return refine(image, fillUnsure(matte, crop[1] + crop[3] >= size.height), crop, size);
  }

  return { find };
})();

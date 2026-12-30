"use strict";

// Correct faces on this device. Tones change through a small map of differences, so that the fine texture of the photo stays.
// Shapes change by moving pixels around the eyes and the jaw.
const faceRetouch = (() => {
  const none = { redEye: false, spots: false, smooth: 0, wrinkles: 0, eyes: 0, slim: 0 };
  const mapSize = 640;
  const largestPatch = 2048;
  const gridStep = 8;
  // The points of each part, in the order of the MediaPipe face mesh.
  const outline = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
    152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
  const eyes = [
    { edge: [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246], iris: [468, 469, 470, 471, 472] },
    { edge: [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466], iris: [473, 474, 475, 476, 477] },
  ];
  const brows = [[70, 63, 105, 66, 107, 55, 65, 52, 53, 46], [300, 293, 334, 296, 336, 285, 295, 282, 283, 276]];
  const lips = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185];
  const nostrils = [64, 98, 97, 2, 326, 327, 294];
  // Faces measured for the photo that is shown.
  let kept = null;

  function smoothstep(low, high, value) {
    const x = clamp((value - low) / (high - low), 0, 1);
    return x * x * (3 - 2 * x);
  }

  function distance(first, second) {
    return Math.hypot(first.x - second.x, first.y - second.y);
  }

  function changes(settings) {
    return Boolean(settings) && Object.keys(none).some((name) => settings[name]);
  }

  // Where a face is in the photo: its size, its axes and the area that a correction can reach.
  function place(points, image) {
    const width = Math.max(distance(points[234], points[454]), 0.7 * distance(points[10], points[152]));
    const across = { x: points[454].x - points[234].x, y: points[454].y - points[234].y };
    const angle = Math.atan2(across.y, across.x);
    // The outline ends below the hairline, so the skin is looked for further up. What is hair there drops out by its color.
    const raised = points.slice();
    const up = { x: points[10].x - points[152].x, y: points[10].y - points[152].y };
    const length = Math.hypot(up.x, up.y) || 1;
    const above = (point) => ((point.x - points[168].x) * up.x + (point.y - points[168].y) * up.y) / length;
    for (const index of outline) {
      const lift = 0.22 * smoothstep(0.1, 0.8, above(points[index]) / above(points[10]));
      raised[index] = { x: points[index].x + up.x * lift, y: points[index].y + up.y * lift };
    }
    const edge = outline.map((index) => raised[index]);
    const margin = 0.5 * width;
    const left = Math.max(0, Math.floor(Math.min(...edge.map(({ x }) => x)) - margin));
    const top = Math.max(0, Math.floor(Math.min(...edge.map(({ y }) => y)) - margin * 0.6));
    const right = Math.min(image.naturalWidth, Math.ceil(Math.max(...edge.map(({ x }) => x)) + margin));
    const bottom = Math.min(image.naturalHeight, Math.ceil(Math.max(...edge.map(({ y }) => y)) + margin));
    return { points, raised, width, angle, left, top, areaWidth: right - left, areaHeight: bottom - top };
  }

  function readArea(image, { left, top, areaWidth, areaHeight }, scale) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(areaWidth * scale));
    canvas.height = Math.max(1, Math.round(areaHeight * scale));
    const drawing = canvas.getContext("2d", { colorSpace: "srgb", willReadFrequently: true });
    drawing.imageSmoothingQuality = "high";
    drawing.drawImage(image, left, top, areaWidth, areaHeight, 0, 0, canvas.width, canvas.height);
    return { canvas, drawing, pixels: drawing.getImageData(0, 0, canvas.width, canvas.height) };
  }

  // Draw areas into a map from 0 to 1 with soft edges. `paint` fills in white and clears in black.
  function drawMask(map, softness, paint, background = "#000") {
    const canvas = document.createElement("canvas");
    canvas.width = map.width;
    canvas.height = map.height;
    const drawing = canvas.getContext("2d", { willReadFrequently: true });
    drawing.lineJoin = drawing.lineCap = "round";
    drawing.fillStyle = background;
    drawing.fillRect(0, 0, map.width, map.height);
    const shape = (points, indexes, color, widen = 0, closed = true) => {
      drawing.fillStyle = drawing.strokeStyle = color;
      drawing.beginPath();
      for (const index of indexes) {
        drawing.lineTo((points[index].x - map.left) * map.scale, (points[index].y - map.top) * map.scale);
      }
      if (closed) {
        drawing.closePath();
        drawing.fill();
      }
      if (widen) {
        drawing.lineWidth = widen * 2 * map.scale;
        drawing.stroke();
      }
    };
    paint(shape);
    const { data } = drawing.getImageData(0, 0, map.width, map.height);
    const values = new Float32Array(map.width * map.height);
    for (let i = 0; i < values.length; i += 1) values[i] = data[i * 4] / 255;
    const reach = Math.max(1, Math.round(softness * map.scale));
    return boxAverage(boxAverage(values, map.width, map.height, reach), map.width, map.height, reach);
  }

  function lumaOf([red, green, blue]) {
    return red.map((value, i) => luminance(value, green[i], blue[i]));
  }

  // The average of the cells that count, around each cell.
  function averageOf(values, weights, total, map, reach) {
    const sums = boxAverage(values.map((value, i) => value * weights[i]), map.width, map.height, reach);
    return sums.map((sum, i) => total[i] > 0.02 ? sum / total[i] : values[i]);
  }

  // How far each cell is skin: inside the outline, away from the eyes, brows, lips and nostrils, and colored like the rest.
  function findSkin(map, face, channels) {
    const { width } = face;
    const area = drawMask(map, 0.012 * width, (shape) => {
      shape(face.raised, outline, "#fff");
      for (const { edge } of eyes) shape(face.points, edge, "#000", 0.035 * width);
      for (const brow of brows) shape(face.points, brow, "#000", 0.02 * width);
      shape(face.points, lips, "#000", 0.02 * width);
      shape(face.points, nostrils, "#000", 0.022 * width, false);
    });
    const reach = Math.max(1, Math.round(0.02 * width * map.scale));
    const [red, green, blue] = channels.map((values) => boxAverage(values, map.width, map.height, reach));
    const inside = [];
    for (let i = 0; i < area.length; i += 7) if (area[i] > 0.9) inside.push(i);
    if (!inside.length) return area.fill(0);
    const middle = (values) => values.sort((first, second) => first - second)[values.length >> 1];
    const luma = (i) => luminance(red[i], green[i], blue[i]);
    const light = Math.max(1, middle(inside.map(luma)));
    const warmth = middle(inside.map((i) => (red[i] - luma(i)) / (luma(i) + 12)));
    const coolness = middle(inside.map((i) => (blue[i] - luma(i)) / (luma(i) + 12)));
    // Beards and fringes have far more fine contrast than skin, wrinkles included.
    const fine = lumaOf(channels);
    const blurred = boxAverage(fine, map.width, map.height, Math.max(1, Math.round(0.008 * width * map.scale)));
    const rough = boxAverage(fine.map((value, i) => Math.abs(value - blurred[i]) / (blurred[i] + 12)), map.width, map.height, Math.max(2, Math.round(0.03 * width * map.scale)));
    return area.map((value, i) => {
      if (!value) return 0;
      const level = luma(i);
      const apart = Math.hypot((red[i] - level) / (level + 12) - warmth, (blue[i] - level) / (level + 12) - coolness);
      return value * (1 - smoothstep(0.16, 0.34, apart)) * smoothstep(0.28, 0.5, level / light) * (1 - smoothstep(0.035, 0.065, rough[i]));
    });
  }

  // Small marks that are darker or redder than the skin around them. Long shapes are lines or hair, and very dark ones are moles.
  function findSpots(map, face, channels, skin) {
    const size = face.width * map.scale;
    const [columns, rows] = [map.width, map.height];
    const luma = lumaOf(channels);
    const redness = channels[0].map((red, i) => 100 * (red - channels[1][i]) / (luma[i] + 12));
    const near = Math.max(1, Math.round(0.006 * size));
    const wide = Math.max(3, Math.round(0.05 * size));
    const total = boxAverage(skin, columns, rows, wide);
    const compare = (values) => {
      const around = averageOf(values, skin, total, map, wide);
      return boxAverage(values, columns, rows, near).map((value, i) => around[i] - value);
    };
    const [darker, paler] = [compare(luma), compare(redness)];
    const strength = darker.map((value, i) => skin[i] < 0.6 ? 0 : Math.max(value / (0.045 * luma[i] + 2), -paler[i] / 7));
    const [least, most] = [(0.008 * size) ** 2, (0.075 * size) ** 2];
    const marks = new Float32Array(strength.length);
    const seen = new Uint8Array(strength.length);
    for (let start = 0; start < strength.length; start += 1) {
      if (seen[start] || strength[start] < 1) continue;
      const cells = [start];
      seen[start] = 1;
      let [sumX, sumY, sumXX, sumYY, sumXY, edge, contrast] = [0, 0, 0, 0, 0, false, 0];
      for (let next = 0; next < cells.length; next += 1) {
        const cell = cells[next];
        const x = cell % columns;
        const y = (cell - x) / columns;
        sumX += x; sumY += y; sumXX += x * x; sumYY += y * y; sumXY += x * y;
        contrast = Math.max(contrast, darker[cell] / (luma[cell] + darker[cell] + 1));
        if (!x || !y || x === columns - 1 || y === rows - 1) { edge = true; continue; }
        for (const other of [cell - 1, cell + 1, cell - columns, cell + columns]) {
          // A mark that touches an eye, a brow or the hair belongs to it.
          if (skin[other] < 0.6) edge = true;
          else if (!seen[other] && strength[other] >= 1) { seen[other] = 1; cells.push(other); }
        }
      }
      const count = cells.length;
      if (edge || count < least || count > most || contrast > 0.42) continue;
      const [xx, yy, xy] = [sumXX / count - (sumX / count) ** 2, sumYY / count - (sumY / count) ** 2, sumXY / count - sumX * sumY / count ** 2];
      const spread = Math.hypot((xx - yy) / 2, xy);
      if ((xx + yy) / 2 + spread > 6 * Math.max(0.3, (xx + yy) / 2 - spread)) continue;
      for (const cell of cells) marks[cell] = 1;
    }
    // Take in the soft border of each mark.
    const grow = Math.max(1, Math.round(0.009 * size));
    const grown = boxAverage(marks, columns, rows, grow).map((value) => value > 0.04 ? 1 : 0);
    const soft = boxAverage(grown, columns, rows, Math.max(1, Math.round(0.006 * size)));
    return { grown, soft };
  }

  // Everything about a face that does not depend on the settings.
  function measure(image, face, others) {
    const scale = Math.min(1, mapSize / Math.max(face.areaWidth, face.areaHeight));
    const { pixels: { data, width, height } } = readArea(image, face, scale);
    const map = { left: face.left, top: face.top, scale: width / face.areaWidth, width, height };
    const channels = [0, 1, 2].map((channel) => {
      const values = new Float32Array(width * height);
      for (let i = 0; i < values.length; i += 1) values[i] = data[i * 4 + channel];
      return values;
    });
    // Each face leaves the ones beside it to their own correction.
    const own = drawMask(map, 0.03 * face.width, (shape) => {
      for (const other of others) shape(other.points, outline, "#000", 0.02 * other.width);
    }, "#fff");
    const skin = findSkin(map, face, channels).map((value, i) => value * own[i]);
    return { map, channels, own, skin, spots: null, tones: null };
  }

  // The pupils that a flash turned red, back to a dark gray.
  function fixRedEyes({ map, skin }, face, channels) {
    const width = face.width;
    const redness = (i) => channels[0][i] / (Math.max(channels[1][i], channels[2][i]) + 6);
    let [sum, count] = [0, 0];
    for (let i = 0; i < skin.length; i += 5) if (skin[i] > 0.5) { sum += redness(i); count += 1; }
    // In warm light, skin and brown eyes look red too. Only what is clearly redder than the skin counts.
    const least = Math.max(1.7, count ? 1.3 * sum / count : 0);
    const area = drawMask(map, 0.003 * width, (shape) => {
      for (const { edge } of eyes) shape(face.points, edge, "#fff");
    });
    for (const { iris: [middle, ...ring] } of eyes) {
      const center = face.points[middle];
      const radius = 1.35 * ring.reduce((sum, index) => sum + distance(center, face.points[index]), 0) / ring.length;
      const [x, y, reach] = [(center.x - map.left) * map.scale, (center.y - map.top) * map.scale, radius * map.scale];
      // Too few pixels to tell a pupil from its surroundings.
      if (reach < 3.5) continue;
      for (let row = Math.max(0, Math.floor(y - reach)); row < Math.min(map.height, y + reach); row += 1) {
        for (let column = Math.max(0, Math.floor(x - reach)); column < Math.min(map.width, x + reach); column += 1) {
          const i = row * map.width + column;
          const [red, green, blue] = channels.map((values) => values[i]);
          const share = smoothstep(least, least + 0.4, redness(i)) * smoothstep(70, 110, red) * Math.min(1, area[i] * 2)
            * (1 - smoothstep(0.85, 1, Math.hypot(column - x, row - y) / reach));
          if (!share) continue;
          const dark = 0.75 * (green + blue) / 2;
          channels[0][i] += (dark - red) * share;
          channels[1][i] += (dark - green) * share;
          channels[2][i] += (dark - blue) * share;
        }
      }
    }
  }

  function removeSpots({ map, skin, spots: { grown, soft } }, face, channels) {
    const weights = skin.map((value, i) => grown[i] ? 0 : value);
    const reach = Math.max(2, Math.round(0.028 * face.width * map.scale));
    const total = boxAverage(weights, map.width, map.height, reach);
    for (const values of channels) {
      const around = averageOf(values, weights, total, map, reach);
      for (let i = 0; i < values.length; i += 1) if (total[i] > 0.02) values[i] += (around[i] - values[i]) * soft[i];
    }
  }

  // The largest value in a square around each cell, or the smallest one with a `sign` of -1.
  function extremes(values, { width, height }, reach, sign) {
    const span = 2 * reach + 1;
    const pass = (from, count, length, step, stride) => {
      const result = new Float32Array(from.length);
      const padded = length + 2 * reach;
      const before = new Float32Array(padded);
      const after = new Float32Array(padded + 1);
      for (let line = 0; line < count; line += 1) {
        const start = line * stride;
        // The best value from the start of each block up to a place, and from there to the end of the block.
        for (let place = 0; place < padded; place += 1) {
          const value = place < reach || place >= length + reach ? -Infinity : sign * from[start + (place - reach) * step];
          before[place] = place % span && before[place - 1] > value ? before[place - 1] : value;
        }
        for (let place = padded - 1; place >= 0; place -= 1) {
          const value = place < reach || place >= length + reach ? -Infinity : sign * from[start + (place - reach) * step];
          after[place] = (place + 1) % span && place < padded - 1 && after[place + 1] > value ? after[place + 1] : value;
        }
        for (let place = 0; place < length; place += 1) {
          result[start + place * step] = sign * Math.max(after[place], before[place + span - 1]);
        }
      }
      return result;
    };
    return pass(pass(values, height, width, 1, width), width, height, width, 1);
  }

  // Lighten thin lines that are darker than both of their sides.
  function softenWrinkles({ map, skin }, face, channels, amount) {
    const size = face.width * map.scale;
    const luma = boxAverage(lumaOf(channels), map.width, map.height, Math.max(1, Math.round(0.003 * size)));
    const reach = Math.max(2, Math.round(0.03 * size));
    const filled = extremes(extremes(luma, map, reach, 1), map, reach, -1);
    const smooth = boxAverage(filled, map.width, map.height, Math.max(1, reach >> 1));
    for (let i = 0; i < luma.length; i += 1) {
      if (skin[i] < 0.01) continue;
      const lift = amount * 0.8 * skin[i] * Math.max(0, smooth[i] - 1.015 * luma[i]);
      // Folds have more color than the skin around them, so part of the light is added without color.
      for (const values of channels) values[i] += lift * (0.4 + 0.6 * values[i] / (luma[i] + 1));
    }
  }

  // Even out the skin and keep its larger shapes, such as the nose and the cheeks.
  function smoothSkin({ map, skin }, face, channels, amount) {
    const reach = Math.max(2, Math.round(0.035 * face.width * map.scale));
    const average = (values) => boxAverage(values, map.width, map.height, reach);
    const guide = lumaOf(channels);
    const mean = average(guide);
    const square = average(guide.map((value) => value * value));
    const spread = square.map((value, i) => Math.max(0, value - mean[i] * mean[i]));
    for (const values of channels) {
      const middle = average(values);
      const shared = average(values.map((value, i) => value * guide[i]));
      const slope = shared.map((value, i) => (value - middle[i] * mean[i]) / (spread[i] + 220));
      const offset = average(middle.map((value, i) => value - slope[i] * mean[i]));
      const steady = average(slope);
      for (let i = 0; i < values.length; i += 1) {
        const share = amount * skin[i];
        // A little light goes with it, less where the skin is already bright.
        if (share) values[i] += (steady[i] * guide[i] + offset[i] - values[i]) * share * 0.72 + share * 5 * (1 - values[i] / 255);
      }
    }
  }

  // The change of each color, for the corrections that leave shapes alone. Null when there are none.
  function tonesOf(measured, face, { redEye, spots, smooth, wrinkles }) {
    if (!redEye && !spots && !smooth && !wrinkles) return null;
    const key = [redEye, spots, smooth, wrinkles].join();
    if (measured.tones?.key === key) return measured.tones.changes;
    const channels = measured.channels.map((values) => values.slice());
    if (redEye) fixRedEyes(measured, face, channels);
    if (spots) {
      measured.spots ??= findSpots(measured.map, face, measured.channels, measured.skin);
      removeSpots(measured, face, channels);
    }
    if (wrinkles) softenWrinkles(measured, face, channels, wrinkles / 100);
    if (smooth) smoothSkin(measured, face, channels, smooth / 100);
    const result = new Float32Array(channels[0].length * 3);
    channels.forEach((values, channel) => {
      for (let i = 0; i < values.length; i += 1) result[i * 3 + channel] = values[i] - measured.channels[channel][i];
    });
    measured.tones = { key, changes: result };
    return result;
  }

  // The distance from the middle line to the outline on one side, at each height of the face.
  function sideReach(side, height) {
    let [above, below] = [side[0], side.at(-1)];
    for (const point of side) {
      if (point.v <= height && point.v >= above.v) above = point;
      if (point.v >= height && point.v <= below.v) below = point;
    }
    const share = below.v > above.v ? clamp((height - above.v) / (below.v - above.v), 0, 1) : 0;
    return Math.abs(above.u + (below.u - above.u) * share);
  }

  // Where each cell of a coarse grid takes its pixels from, as an offset in pixels of the photo.
  function shapeOf({ map, own }, face, settings) {
    if (!settings.eyes && !settings.slim) return null;
    const { points, angle } = face;
    const columns = Math.ceil(map.width / gridStep) + 1;
    const rows = Math.ceil(map.height / gridStep) + 1;
    const offsets = new Float32Array(columns * rows * 2);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const middle = { x: (points[10].x + points[152].x) / 2, y: (points[10].y + points[152].y) / 2 };
    const turned = ({ x, y }) => ({ u: (x - middle.x) * cos + (y - middle.y) * sin, v: (y - middle.y) * cos - (x - middle.x) * sin });
    const contour = outline.map((index) => turned(points[index]));
    const sides = [contour.slice(18).concat(contour[0]).reverse(), contour.slice(0, 19)];
    const eyeLevel = eyes.reduce((sum, { edge }) => sum + turned(points[edge[0]]).v / 2, 0);
    const chin = turned(points[152]).v;
    const widest = sides.map((side) => Math.max(...side.map(({ u }) => Math.abs(u))));
    // Turned away, a face has one narrow side, which is left as it is.
    const balance = widest.map((reach) => smoothstep(0.25, 0.45, reach / (widest[0] + widest[1])));
    const lenses = eyes.map(({ edge }) => ({
      x: edge.reduce((sum, index) => sum + points[index].x / edge.length, 0), y: edge.reduce((sum, index) => sum + points[index].y / edge.length, 0),
      radius: 1.05 * distance(points[edge[0]], points[edge[8]]),
    }));
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const x = map.left + column * gridStep / map.scale;
        const y = map.top + row * gridStep / map.scale;
        const cell = Math.min(map.height - 1, row * gridStep) * map.width + Math.min(map.width - 1, column * gridStep);
        const i = (row * columns + column) * 2;
        for (const { x: eyeX, y: eyeY, radius } of lenses) {
          const apart = Math.hypot(x - eyeX, y - eyeY) / radius;
          if (apart >= 1) continue;
          const pull = -0.2 * settings.eyes / 100 * (1 - apart * apart) ** 2;
          offsets[i] += (x - eyeX) * pull;
          offsets[i + 1] += (y - eyeY) * pull;
        }
        if (settings.slim) {
          const { u, v } = turned({ x, y });
          const side = u < 0 ? 0 : 1;
          const reach = Math.max(sideReach(sides[side], Math.min(v, chin)), 0.5 * widest[side]);
          const out = Math.abs(u) / reach;
          // Strongest at the outline, and gone before the middle of the face and the edge of the area.
          const bump = out < 1 ? smoothstep(0.1, 1, out) : 1 - smoothstep(1, 1.8, out);
          const height = smoothstep(eyeLevel, eyeLevel + 0.55 * (chin - eyeLevel), v) * (1 - smoothstep(chin, chin + 0.4 * (chin - eyeLevel), v));
          const push = Math.sign(u) * 0.12 * settings.slim / 100 * reach * bump * height * balance[side];
          offsets[i] += push * cos;
          offsets[i + 1] += push * sin;
        }
        offsets[i] *= own[cell];
        offsets[i + 1] *= own[cell];
      }
    }
    return { columns, rows, offsets };
  }

  // Bring one face to the size it is drawn at, with the changes applied.
  function correct(image, face, measured, settings, drawnScale) {
    const { map, own, skin } = measured;
    const tones = tonesOf(measured, face, settings);
    const shape = shapeOf(measured, face, settings);
    const { canvas, drawing, pixels } = readArea(image, face, Math.min(1, drawnScale, largestPatch / Math.max(face.areaWidth, face.areaHeight)));
    const { width, height, data } = pixels;
    const from = shape ? data.slice() : data;
    const toMap = map.width / width;
    const toPatch = width / face.areaWidth;
    const lastColumn = map.width - 1.001;
    const lastRow = map.height - 1.001;
    for (let y = 0, i = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1, i += 4) {
        let mapX = (x + 0.5) * toMap - 0.5;
        let mapY = (y + 0.5) * toMap - 0.5;
        mapX = mapX < 0 ? 0 : mapX > lastColumn ? Math.max(0, lastColumn) : mapX;
        mapY = mapY < 0 ? 0 : mapY > lastRow ? Math.max(0, lastRow) : mapY;
        let moved = 0;
        if (shape) {
          const column = mapX / gridStep | 0;
          const row = mapY / gridStep | 0;
          const across = mapX / gridStep - column;
          const down = mapY / gridStep - row;
          const k = (row * shape.columns + column) * 2;
          const below = k + shape.columns * 2;
          const { offsets } = shape;
          const weights0 = (1 - across) * (1 - down);
          const weights1 = across * (1 - down);
          const weights2 = (1 - across) * down;
          const weights3 = across * down;
          const moveX = (offsets[k] * weights0 + offsets[k + 2] * weights1 + offsets[below] * weights2 + offsets[below + 2] * weights3) * toPatch;
          const moveY = (offsets[k + 1] * weights0 + offsets[k + 3] * weights1 + offsets[below + 1] * weights2 + offsets[below + 3] * weights3) * toPatch;
          moved = Math.abs(moveX) + Math.abs(moveY);
          if (moved > 0.02) {
            const sourceX = clamp(x + moveX, 0, width - 1);
            const sourceY = clamp(y + moveY, 0, height - 1);
            const left = Math.min(width - 2, sourceX | 0);
            const top = Math.min(height - 2, sourceY | 0);
            const right = sourceX - left;
            const lower = sourceY - top;
            const j = (top * width + left) * 4;
            for (let channel = 0; channel < 4; channel += 1) {
              data[i + channel] = (from[j + channel] * (1 - right) + from[j + 4 + channel] * right) * (1 - lower)
                + (from[j + width * 4 + channel] * (1 - right) + from[j + width * 4 + 4 + channel] * right) * lower;
            }
            mapX = clamp(mapX + moveX * toMap, 0, lastColumn);
            mapY = clamp(mapY + moveY * toMap, 0, lastRow);
          }
        }
        const column = mapX | 0;
        const row = mapY | 0;
        const cell = row * map.width + column;
        let changed = moved;
        if (tones) {
          const across = mapX - column;
          const down = mapY - row;
          const k = cell * 3;
          const below = k + map.width * 3;
          for (let channel = 0; channel < 3; channel += 1) {
            const change = (tones[k + channel] * (1 - across) + tones[k + 3 + channel] * across) * (1 - down)
              + (tones[below + channel] * (1 - across) + tones[below + 3 + channel] * across) * down;
            data[i + channel] += change;
            changed += change < 0 ? -change : change;
          }
        }
        // Leave the rest of the photo as it was drawn.
        data[i + 3] *= changed > 0.5 ? 1 : changed * 2;
      }
    }
    drawing.putImageData(pixels, 0, 0);
    return canvas;
  }

  // Corrected pictures of the faces, each with the area of the photo it covers. `drawnScale` is output pixels for each photo pixel.
  function patches(image, faces, settings, drawnScale) {
    if (!faces?.length || !changes(settings)) return [];
    if (kept?.image !== image || kept.faces !== faces) {
      const placed = faces.map((points) => place(points, image));
      kept = { image, faces, placed, measured: [], key: "", patches: [] };
    }
    const key = JSON.stringify([settings, drawnScale]);
    if (kept.key !== key) {
      const { placed, measured } = kept;
      kept.patches = placed.map((face, i) => {
        measured[i] ??= measure(image, face, placed.filter((other) => other !== face));
        return { canvas: correct(image, face, measured[i], settings, drawnScale), area: [face.left, face.top, face.areaWidth, face.areaHeight] };
      });
      kept.key = key;
    }
    return kept.patches;
  }

  function release() {
    kept = null;
  }

  return { none, changes, patches, release };
})();

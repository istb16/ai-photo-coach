"use strict";

// Blur what is behind the subject, as a lens with a wide aperture would.
const backgroundBlur = (() => {
  const widest = 0.03; // reach of the strongest blur, as a share of the longest side
  const reachInCells = 12;
  const largestWork = 1200;
  let kept = null;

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
    const work = createPixelCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), "high");
    const mask = createPixelCanvas(context.canvas.width, context.canvas.height, "high");
    drawOutline(mask.drawing);
    const outline = createPixelCanvas(work.canvas.width, work.canvas.height, "high");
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

  return { draw, release };
})();

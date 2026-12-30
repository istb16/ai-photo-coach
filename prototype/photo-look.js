"use strict";

// Finish the light and color of a photo. Everything is worked out on this device from the photo's own pixels,
// and what the detector found decides how far each kind of photo goes.
const photoLook = (() => {
  const levels = 256;
  const steps = 4; // entries of the tone table for each brightness level
  const largeCanvas = 3e6;
  const measured = new WeakMap();
  let kept = null;
  // How strongly each look opens shadows, holds highlights and brings out structure.
  const looks = {
    auto: { contrast: 0.22, shadows: 0.1, highlights: 0.08, detail: 1.12, vibrance: 1 },
    hdr: { contrast: 0, shadows: 0.7, highlights: 0.6, detail: 2.3, vibrance: 2.2 },
  };
  // More color suits food, plants and views. People keep their skin tones.
  const kinds = {
    food: { vibrance: 0.26, warmth: 0.015, plates: true }, dish: { vibrance: 0.26, warmth: 0.015, plates: true },
    drink: { vibrance: 0.2, warmth: 0.01, plates: true },
    plant: { vibrance: 0.24, warmth: 0 }, person: { vibrance: 0.1, warmth: 0 }, animal: { vibrance: 0.14, warmth: 0 },
    view: { vibrance: 0.28, warmth: 0 }, other: { vibrance: 0.18, warmth: 0 },
  };

  function read(image, longestSide) {
    const sample = document.createElement("canvas");
    Object.assign(sample, limitedSize(image.naturalWidth, image.naturalHeight, longestSide));
    const { width, height } = sample;
    const drawing = sample.getContext("2d", { colorSpace: "srgb", willReadFrequently: true });
    drawing.drawImage(image, 0, 0, width, height);
    return { width, height, pixels: drawing.getImageData(0, 0, width, height).data };
  }

  function quantile(counts, share) {
    const total = counts.reduce((sum, count) => sum + count, 0);
    let passed = 0;
    for (let level = 0; level < levels; level += 1) {
      passed += counts[level];
      if (passed > total * share) return level;
    }
    return levels - 1;
  }

  function middleOf({ width, height, pixels }, area) {
    const counts = new Uint32Array(levels);
    const right = Math.min(width, (area.left + area.width) * width);
    const bottom = Math.min(height, (area.top + area.height) * height);
    for (let y = Math.max(0, Math.floor(area.top * height)); y < bottom; y += 1) {
      for (let x = Math.max(0, Math.floor(area.left * width)); x < right; x += 1) {
        const i = 4 * (y * width + x);
        if (pixels[i + 3] > 200) counts[Math.round(luminance(pixels[i], pixels[i + 1], pixels[i + 2]))] += 1;
      }
    }
    return quantile(counts, 0.5);
  }

  // The average color of the pixels that `accepts` picks. Null when there are too few to tell a tint from the scene.
  function tintOf({ sample: { pixels }, seen }, smallestShare, accepts) {
    const sums = [0, 0, 0];
    let count = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] <= 200) continue;
      const [red, green, blue] = [pixels[i], pixels[i + 1], pixels[i + 2]];
      if (!accepts(luminance(red, green, blue), Math.max(red, green, blue) - Math.min(red, green, blue))) continue;
      count += 1;
      sums[0] += red;
      sums[1] += green;
      sums[2] += blue;
    }
    return count && count >= seen * smallestShare ? sums.map((sum) => Math.max(1, sum / count)) : null;
  }

  // The brightness range of the whole photo, and the tint of what should be gray.
  function measure(image) {
    if (measured.has(image)) return measured.get(image);
    const sample = read(image, 256);
    const { pixels } = sample;
    const counts = new Uint32Array(levels);
    let seen = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] <= 200) continue;
      counts[Math.round(luminance(pixels[i], pixels[i + 1], pixels[i + 2]))] += 1;
      seen += 1;
    }
    const result = {
      sample, seen, darkest: quantile(counts, 0.005), middle: quantile(counts, 0.5),
      bright: quantile(counts, 0.85), brightest: quantile(counts, 0.995),
    };
    result.gray = tintOf(result, 0.15, (luma, chroma) => luma >= 40 && luma <= 225 && chroma <= 36);
    measured.set(image, result);
    return result;
  }

  function toneTable({ darkest, middle, brightest }, subject, { contrast, shadows, highlights }) {
    const black = Math.min(darkest, 24) * 0.8;
    const white = Math.max(brightest, 204);
    // A subject that is darker than the rest, as against the light, counts more. One that is brighter is left alone.
    const metered = clamp(subject === null ? middle : Math.min(middle, middle * 0.4 + subject * 0.6), 4, 250);
    // Night views stay dark: most of the picture is black, and only the lights are bright.
    const isNight = middle < 45 && brightest > 170;
    const gamma = clamp((Math.log(118 / 255) / Math.log(metered / 255)) ** 0.55, isNight ? 0.88 : 0.72, 1.02);
    const table = new Float32Array((levels - 1) * steps + 1);
    for (let i = 1; i < table.length; i += 1) {
      const level = i / steps;
      let x = clamp((level - black) / (white - black), 0, 1) ** gamma;
      x += contrast * 4 * x * (1 - x) * (x - 0.42);
      x += (isNight ? shadows / 2 : shadows) * 1.6 * x * (1 - x) ** 3 - highlights * 1.6 * x ** 3 * (1 - x);
      table[i] = x * 255 / level;
    }
    table[0] = table[1];
    return table;
  }

  // Everything that turns one photo into its finished version. `content` is what the detector found, or null.
  function plan(image, look, content) {
    const light = measure(image);
    const strength = looks[look];
    const { vibrance, warmth, plates } = kinds[content?.kind] ?? kinds.other;
    const subject = content?.area ? middleOf(light.sample, content.area) : null;
    // The brightest part of a meal is mostly plates, cups and rice, which shows how warm the lamp is.
    const gray = plates ? tintOf(light, 0.04, (luma) => luma >= light.bright - 1 && luma < 250) : light.gray;
    const reach = plates ? 0.14 : 0.06;
    const average = gray && luminance(...gray);
    const gains = gray ? gray.map((value) => clamp((average / value) ** 0.5, 1 - reach, 1 + reach)) : [1, 1, 1];
    return {
      gains: [gains[0] * (1 + warmth), gains[1], gains[2] * (1 - warmth)],
      tones: toneTable(light, subject, strength),
      // Strong structure would age faces.
      detail: content?.hasPeople ? 1 + (strength.detail - 1) * 0.4 : strength.detail, vibrance: vibrance * strength.vibrance,
    };
  }

  // Average over a square around each cell, with the edges repeated.
  function boxAverage(values, width, height, reach) {
    const across = new Float32Array(values.length);
    const result = new Float32Array(values.length);
    const span = 2 * reach + 1;
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      let sum = 0;
      for (let x = -reach; x <= reach; x += 1) sum += values[row + clamp(x, 0, width - 1)];
      for (let x = 0; x < width; x += 1) {
        across[row + x] = sum / span;
        sum += values[row + Math.min(width - 1, x + reach + 1)] - values[row + Math.max(0, x - reach)];
      }
    }
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      for (let y = -reach; y <= reach; y += 1) sum += across[clamp(y, 0, height - 1) * width + x];
      for (let y = 0; y < height; y += 1) {
        result[y * width + x] = sum / span;
        sum += across[Math.min(height - 1, y + reach + 1) * width + x] - across[Math.max(0, y - reach) * width + x];
      }
    }
    return result;
  }

  // Split a small copy into the light of each area and its structure, following the edges so that no halos appear.
  // The light at a pixel is `slope` times its brightness plus `offset`.
  function readLight(canvas, [left, top, width, height]) {
    const small = document.createElement("canvas");
    Object.assign(small, limitedSize(width, height, 256));
    const drawing = small.getContext("2d", { colorSpace: "srgb", willReadFrequently: true });
    drawing.imageSmoothingQuality = "high";
    drawing.drawImage(canvas, left, top, width, height, 0, 0, small.width, small.height);
    const luma = lumaValues(drawing.getImageData(0, 0, small.width, small.height).data);
    const reach = Math.max(2, Math.round(Math.max(small.width, small.height) / 24));
    const average = (values) => boxAverage(values, small.width, small.height, reach);
    const mean = average(luma);
    const square = average(luma.map((value) => value * value));
    const slope = mean.map((value, i) => {
      const spread = Math.max(0, square[i] - value * value);
      return spread / (spread + 500);
    });
    return { width: small.width, height: small.height, slope: average(slope), offset: average(mean.map((value, i) => value * (1 - slope[i]))) };
  }

  // Finish one area of a canvas. `amount` goes from 0, the original, to 1.
  function apply(context, [x, y, width, height], { gains, tones, detail, vibrance }, amount = 1) {
    const left = Math.max(0, Math.floor(x));
    const top = Math.max(0, Math.floor(y));
    const right = Math.min(context.canvas.width, Math.ceil(x + width));
    const bottom = Math.min(context.canvas.height, Math.ceil(y + height));
    const area = [left, top, right - left, bottom - top];
    const light = readLight(context.canvas, area);
    const pixels = context.getImageData(...area);
    const { data, width: columns, height: rows } = pixels;
    const cells = new Uint16Array(columns);
    const between = new Float32Array(columns);
    for (let column = 0; column < columns; column += 1) {
      const place = clamp((column + 0.5) * light.width / columns - 0.5, 0, Math.max(0, light.width - 1.001));
      cells[column] = place;
      between[column] = place - cells[column];
    }
    const slopes = new Float32Array(light.width + 1);
    const offsets = new Float32Array(light.width + 1);
    const [redGain, greenGain, blueGain] = gains;
    for (let row = 0, i = 0; row < rows; row += 1) {
      const place = clamp((row + 0.5) * light.height / rows - 0.5, 0, light.height - 1);
      const above = Math.floor(place) * light.width;
      const below = Math.min(light.height - 1, Math.floor(place) + 1) * light.width;
      const down = place - Math.floor(place);
      for (let cell = 0; cell < light.width; cell += 1) {
        slopes[cell] = light.slope[above + cell] * (1 - down) + light.slope[below + cell] * down;
        offsets[cell] = light.offset[above + cell] * (1 - down) + light.offset[below + cell] * down;
      }
      slopes[light.width] = slopes[light.width - 1];
      offsets[light.width] = offsets[light.width - 1];
      for (let column = 0; column < columns; column += 1, i += 4) {
        if (!data[i + 3]) continue;
        const red = data[i] * redGain;
        const green = data[i + 1] * greenGain;
        const blue = data[i + 2] * blueGain;
        const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
        const cell = cells[column];
        const across = between[column];
        const base = (slopes[cell] + (slopes[cell + 1] - slopes[cell]) * across) * luma
          + offsets[cell] + (offsets[cell + 1] - offsets[cell]) * across;
        // Structure in the darkest areas is mostly noise.
        const structure = 1 + (detail - 1) * (base < 96 ? base / 96 : 1);
        const tone = tones[base >= 255 ? tones.length - 1 : (base * steps + 0.5) | 0];
        let target = tone * (base + (luma - base) * structure);
        target = target < 0 ? 0 : target > 255 ? 255 : target;
        const most = red > green ? (red > blue ? red : blue) : (green > blue ? green : blue);
        // Brightening a strong color further would only wash it out.
        const fullest = most > 1 ? luma * 255 / most : target;
        if (target > luma && target > fullest) target -= (target - (fullest > luma ? fullest : luma)) * 0.75;
        const ratio = luma > 0.5 ? target / luma : 1;
        const least = red < green ? (red < blue ? red : blue) : (green < blue ? green : blue);
        const dullness = most > 0 ? least / most : 1;
        // Hues common in skin get less color, without detecting faces.
        const skinLike = red - green >= 9 && green - blue >= 5 && red - green < 2.5 * (green - blue);
        let color = ratio * (1 + vibrance * dullness * (skinLike ? 0.35 : 1));
        // Keep the hue of bright colors by easing their color instead of cutting one channel off.
        const excess = (most - luma) * color;
        if (target + excess > 255) color *= (255 - target) / excess;
        data[i] += (target + (red - luma) * color - data[i]) * amount;
        data[i + 1] += (target + (green - luma) * color - data[i + 1]) * amount;
        data[i + 2] += (target + (blue - luma) * color - data[i + 2]) * amount;
      }
    }
    context.putImageData(pixels, left, top);
  }

  // Draw the finished photo over the original, which is already on the canvas. `frame` says which part is where.
  function draw(context, image, destination, { look, amount, content }, frame) {
    const key = JSON.stringify([context.canvas.width, context.canvas.height, destination, frame, look, content]);
    if (kept?.image !== image || kept.key !== key) {
      const { width, height } = context.canvas;
      if (width * height < largeCanvas) {
        apply(context, destination, plan(image, look, content), amount / 100);
        return;
      }
      // Keep a large photo, so that moving a slider only has to blend it.
      kept = null;
      const canvas = document.createElement("canvas");
      Object.assign(canvas, { width, height });
      const drawing = canvas.getContext("2d");
      drawing.drawImage(context.canvas, 0, 0);
      apply(drawing, destination, plan(image, look, content));
      kept = { image, key, canvas };
    }
    context.save();
    context.globalCompositeOperation = "source-atop";
    context.globalAlpha = amount / 100;
    context.drawImage(kept.canvas, 0, 0);
    context.restore();
  }

  function release() {
    kept = null;
  }

  return { draw, release };
})();

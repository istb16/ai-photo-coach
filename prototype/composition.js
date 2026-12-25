"use strict";

const compositionPresets = {
  person: {
    full: { label: "全身", guide: "頭を中央の列に入れ、頭上と足元に余白を残しましょう。" },
    upper: { label: "上半身", guide: "目元を上の三分割線に近づけてみましょう。", y: 1 / 3 },
    gaze: { label: "視線の先に余白", guide: "目元を上の三分割線に近づけ、視線の先に余白を残しましょう。", y: 1 / 3 },
  },
  food: {
    plate: { label: "皿全体", guide: "真上から、皿の全体を中央に入れる構図を試してみましょう。", x: 0.5, y: 0.5 },
    detail: { label: "高さ・断面", guide: "少し斜めから、高さや断面が見える位置を探してみましょう。", x: 0.5 },
    thirds: { label: "左寄せ", guide: "料理を左の三分割線に寄せ、右に余白を残しましょう。", x: 1 / 3 },
  },
  object: {
    center: { label: "中央", guide: "モノの形が見えるよう、中央に置いて周りに余白を残しましょう。", x: 0.5 },
    left: { label: "左寄せ", guide: "モノを左の三分割線に寄せ、右に余白を残しましょう。", x: 1 / 3 },
    right: { label: "右寄せ", guide: "モノを右の三分割線に寄せ、左に余白を残しましょう。", x: 2 / 3 },
  },
  plush: {
    subject: { label: "ぬいを主役に", guide: "ぬいの目の高さから、表情が見えるよう中央に収めましょう。", x: 0.5, y: 0.5 },
    place: { label: "場所も見せる", guide: "ぬいを下の線の左右どちらかに置き、空いた側に看板や景色を入れてみましょう。", y: 2 / 3 },
  },
  landscape: {
    sky: { label: "空を広く", guide: "空を広く見せるなら、水平線を下の三分割線に合わせてみましょう。", y: 2 / 3 },
    ground: { label: "地上を広く", guide: "地上を広く見せるなら、水平線を上の三分割線に合わせてみましょう。", y: 1 / 3 },
    reflection: { label: "水面の反射", guide: "上下の対称を見せるなら、水面の境目を中央に合わせてみましょう。", y: 0.5 },
  },
};

function horizontalBoundary(pixels, width, height) {
  // Require one long, nearly level boundary between two locally consistent tones.
  // The result is a visual reference only: a pixel boundary cannot identify the horizon.
  const luma = new Float32Array(width * height);
  for (let i = 0; i < luma.length; i += 1) {
    luma[i] = luminance(pixels[4 * i], pixels[4 * i + 1], pixels[4 * i + 2]);
  }
  const peaks = [];
  for (let y = Math.ceil(height / 5); y < height * 0.8; y += 1) {
    let rising = 0;
    let falling = 0;
    const margin = Math.floor(width / 10);
    for (let x = margin; x < width - margin; x += 1) {
      const above = luma[(y - 2) * width + x];
      const below = luma[(y + 1) * width + x];
      if (Math.abs(above - luma[(y - 5) * width + x]) > 14
        || Math.abs(below - luma[(y + 4) * width + x]) > 14) continue;
      if (above - below >= 32) falling += 1;
      if (below - above >= 32) rising += 1;
    }
    const support = Math.max(rising, falling) / (width - 2 * margin);
    if (support >= 0.9) peaks.push(y);
  }
  const best = peaks[Math.floor(peaks.length / 2)];
  if (best === undefined || peaks.at(-1) - peaks[0] > 3) return null;
  return best / height;
}

function genreFramingCue(subject, genre, intent, preset) {
  if (!preset) return framingCue(subject);
  if (!subject) return "guide";
  const right = subject.left + subject.width;
  const bottom = subject.top + subject.height;
  const nearEdge = Math.min(subject.left, subject.top, 1 - right, 1 - bottom) < 0.045;
  if (genre === "person") {
    // A person bounding box supplies edge evidence, without locating eyes, head or feet.
    if (intent === "full" && (subject.top < 0.06 || bottom > 0.94)) return "fullEdge";
    if (intent === "full" && nearEdge) return "edge";
    return "guide";
  }
  if (nearEdge && intent !== "detail") return "edge";
  const shift = subject.left + subject.width / 2 - preset.x;
  if (Math.abs(shift) >= 0.12) return shift > 0 ? "right" : "left";
  if (intent === "detail" && subject.width < 0.27 && subject.height < 0.30) return "closer";
  return "guide";
}

function colorGap(pixels, first, second) {
  return Math.max(
    Math.abs(pixels[first] - pixels[second]),
    Math.abs(pixels[first + 1] - pixels[second + 1]),
    Math.abs(pixels[first + 2] - pixels[second + 2]),
  );
}

function backgroundColors(pixels, width, height) {
  let border = [];
  for (let x = 0; x < width; x += 2) {
    border.push(x * 4, ((height - 1) * width + x) * 4);
  }
  for (let y = 1; y < height - 1; y += 2) {
    border.push(y * width * 4, (y * width + width - 1) * 4);
  }

  const total = border.length;
  const colors = [];
  while (colors.length < 3 && border.length > total * 0.18) {
    let bestColor;
    let bestCount = 0;
    for (const color of border) {
      let count = 0;
      for (const point of border) {
        if (colorGap(pixels, color, point) < 29) count += 1;
      }
      if (count > bestCount) {
        bestColor = color;
        bestCount = count;
      }
    }
    if (bestCount < total * 0.14) break;
    colors.push(bestColor);
    border = border.filter((point) => colorGap(pixels, bestColor, point) >= 29);
  }

  return border.length <= total * 0.22 ? colors : [];
}

function foregroundRegions(mask, width, height) {
  const queue = new Int32Array(mask.length);
  const regions = [];

  function add(point, end) {
    if (!mask[point]) return end;
    mask[point] = 0;
    queue[end] = point;
    return end + 1;
  }

  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start]) continue;
    let end = add(start, 0);
    let left = width;
    let right = 0;
    let top = height;
    let bottom = 0;
    for (let head = 0; head < end; head += 1) {
      const point = queue[head];
      const x = point % width;
      const y = Math.floor(point / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      if (x > 0) end = add(point - 1, end);
      if (x + 1 < width) end = add(point + 1, end);
      if (y > 0) end = add(point - width, end);
      if (y + 1 < height) end = add(point + width, end);
    }

    if (end >= mask.length * 0.012) {
      regions.push({ left, right: right + 1, top, bottom: bottom + 1, area: end });
    }
  }
  return regions.sort((first, second) => second.area - first.area);
}

function findSubject(pixels, width, height) {
  // Infer only a distinct region against the visible background. Busy scenes may not yield a candidate.
  const colors = backgroundColors(pixels, width, height);
  if (!colors.length) return null;

  const mask = new Uint8Array(width * height);
  for (let point = 0; point < mask.length; point += 1) {
    mask[point] = Number(colors.every((color) => colorGap(pixels, 4 * point, color) >= 43));
  }

  const regions = foregroundRegions(mask, width, height);
  const [main, rival] = regions;
  if (!main || main.area > mask.length * 0.58) return null;
  if (rival && rival.area >= main.area * 0.58) return null;
  if (regions.slice(1).reduce((sum, region) => sum + region.area, 0) >= main.area) return null;

  const regionWidth = main.right - main.left;
  const regionHeight = main.bottom - main.top;
  const fullWidth = main.left === 0 && main.right === width;
  const fullHeight = main.top === 0 && main.bottom === height;
  if (regionWidth < 5 || regionHeight < 6 || fullWidth || fullHeight) return null;
  if (main.area < regionWidth * regionHeight * 0.36) return null;

  return {
    left: main.left / width,
    top: main.top / height,
    width: regionWidth / width,
    height: regionHeight / height,
  };
}

function framingCue(subject) {
  if (!subject) return "uncertain";

  const x = subject.left + subject.width / 2 - 0.5;
  const y = subject.top + subject.height / 2 - 0.5;
  // Moving the camera toward the subject shifts the subject toward the center of the preview.
  if (Math.abs(x) >= 0.125 && Math.abs(x) >= Math.abs(y)) {
    return x > 0 ? "right" : "left";
  }
  if (Math.abs(y) >= 0.15) return y > 0 ? "down" : "up";
  if (Math.abs(x) >= 0.125) return x > 0 ? "right" : "left";

  const nearEdge = subject.left < 0.035 || subject.top < 0.035
    || subject.left + subject.width > 0.965 || subject.top + subject.height > 0.965;
  if (nearEdge) return "edge";

  // Image occupancy suggests a tighter view, without estimating a physical distance.
  if (subject.width < 0.27 && subject.height < 0.30) return "closer";
  return "framed";
}

function nearbySubject(first, second) {
  if (!first || !second) return first === second;
  return Math.abs(first.left - second.left) < 0.12
    && Math.abs(first.top - second.top) < 0.12
    && Math.abs(first.width - second.width) < 0.15
    && Math.abs(first.height - second.height) < 0.15;
}

// Pick one detected candidate for the chosen genre, or none when two are equally likely.
function mainSubject(subjects, genre, intent) {
  const relevant = subjects.filter(({ kind }) => genre === "auto" || ({
    person: kind === "person",
    food: kind === "food" || kind === "dish",
    object: kind === "phone",
  })[genre]);
  const food = relevant.filter(({ kind }) => kind === "food");
  const matchingDishes = genre === "food" && intent === "plate" ? relevant.filter((dish) =>
    dish.kind === "dish" && food.some((candidate) => {
      const x = candidate.left + candidate.width / 2;
      const y = candidate.top + candidate.height / 2;
      return x >= dish.left && x <= dish.left + dish.width && y >= dish.top && y <= dish.top + dish.height;
    })) : [];
  const candidates = matchingDishes.length ? matchingDishes
    : food.length ? relevant.filter(({ kind }) => kind !== "dish") : relevant;
  const ranked = candidates
    .map((candidate) => ({
      candidate,
      rank: candidate.confidence + 0.28 * Math.sqrt(candidate.width * candidate.height)
        - 0.14 * Math.abs(candidate.left + candidate.width / 2 - 0.5),
    }))
    .sort((first, second) => second.rank - first.rank);
  const [first, second] = ranked;
  return first && (!second || first.rank - second.rank >= 0.09) ? first.candidate : null;
}

function lightingState(pixels, width, height) {
  let total = 0;
  let centerTotal = 0;
  let centerCount = 0;
  let brightCount = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      const luma = luminance(pixels[index], pixels[index + 1], pixels[index + 2]);
      total += luma;
      if (luma >= 236) brightCount += 1;
      if (x >= width / 4 && x < width * 3 / 4 && y >= height / 4 && y < height * 3 / 4) {
        centerTotal += luma;
        centerCount += 1;
      }
    }
  }

  // Provisional display-space cues for the video preview, not exposure measurements.
  const count = width * height;
  const center = centerTotal / centerCount;
  const surroundings = (total - centerTotal) / (count - centerCount);
  if (total / count < 54) return "dark";
  if (center < 102 && surroundings - center > 62) return "backlit";
  if (brightCount / count > 0.38) return "bright";
  return "ready";
}

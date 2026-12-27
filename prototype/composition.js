"use strict";

// Guides fit on one line of a phone screen while framing.
const compositionPresets = {
  person: {
    full: { label: t("全身"), guide: t("頭上と足元に余白を残しましょう") },
    upper: { label: t("上半身"), guide: t("目元を上の線に近づけましょう"), y: 1 / 3 },
    gaze: { label: t("視線の先に余白"), guide: t("視線の先に余白を残しましょう"), y: 1 / 3 },
  },
  food: {
    plate: { label: t("皿全体"), guide: t("真上から、皿全体を中央に"), x: 0.5, y: 0.5 },
    detail: { label: t("高さ・断面"), guide: t("斜めから高さや断面を見せましょう"), x: 0.5 },
    thirds: { label: t("左寄せ"), guide: t("左の線に寄せ、右に余白を残しましょう"), x: 1 / 3 },
  },
  object: {
    center: { label: t("中央"), guide: t("中央に置き、周りに余白を残しましょう"), x: 0.5 },
    left: { label: t("左寄せ"), guide: t("左の線に寄せ、右に余白を残しましょう"), x: 1 / 3 },
    right: { label: t("右寄せ"), guide: t("右の線に寄せ、左に余白を残しましょう"), x: 2 / 3 },
  },
  plush: {
    subject: { label: t("ぬいを主役に"), guide: t("ぬいの目の高さで中央に収めましょう"), x: 0.5, y: 0.5 },
    place: { label: t("場所も見せる"), guide: t("ぬいを下の線に置き、景色も入れましょう"), y: 2 / 3 },
  },
  landscape: {
    sky: { label: t("空を広く"), guide: t("水平線を下の線に合わせ、空を広く"), y: 2 / 3 },
    ground: { label: t("地上を広く"), guide: t("水平線を上の線に合わせ、地上を広く"), y: 1 / 3 },
    reflection: { label: t("水面の反射"), guide: t("水面の境目を中央に合わせましょう"), y: 0.5 },
  },
};

// In automatic mode, a well-placed subject gets the tip for its kind.
const subjectGuides = {
  animal: t("目の高さに下げ、向く先に余白を"),
  drink: t("縁まで入れ、背景に光を入れましょう"),
  plush: compositionPresets.plush.subject.guide,
  plant: t("葉や花に寄るか、背景を離しましょう"),
  vehicle: t("斜め前から、進む先に余白を"),
  goods: t("周りを空け、余白をそろえましょう"),
};
// These kinds need room ahead of them, so they may sit on a thirds line.
const kindsWithRoomAhead = ["animal", "vehicle"];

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
  if (!preset) {
    const cue = framingCue(subject, kindsWithRoomAhead.includes(subject?.kind) ? 0.22 : 0.125);
    return cue === "framed" && subjectGuides[subject.kind] ? "guide" : cue;
  }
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

function framingCue(subject, sideways = 0.125) {
  if (!subject) return "uncertain";

  const x = subject.left + subject.width / 2 - 0.5;
  const y = subject.top + subject.height / 2 - 0.5;
  // Moving the camera toward the subject shifts the subject toward the center of the preview.
  if (Math.abs(x) >= sideways && Math.abs(x) >= Math.abs(y)) {
    return x > 0 ? "right" : "left";
  }
  if (Math.abs(y) >= 0.15) return y > 0 ? "down" : "up";
  if (Math.abs(x) >= sideways) return x > 0 ? "right" : "left";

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
  let relevant = subjects.filter(({ kind }) => genre === "auto" || ({
    person: kind === "person",
    food: ["food", "dish", "drink"].includes(kind),
    object: ["phone", "goods", "drink", "plant"].includes(kind),
  })[genre]);
  // With food chosen, a drink is the subject only when there is no food or dish.
  const meal = genre === "food" ? relevant.filter(({ kind }) => kind !== "drink") : [];
  if (meal.length) relevant = meal;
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

"use strict";

// For the front camera, whose preview shows the line on the other side.
const mirroredGuide = t("線に寄せ、反対側に余白を残しましょう");

// Guides fit on one line of a phone screen while framing. `help` is the matching section of the advice guide.
const compositionPresets = {
  person: {
    full: { label: t("全身"), guide: t("頭上と足元に余白を残しましょう"), help: "full" },
    upper: { label: t("上半身"), guide: t("目元を上の線に近づけましょう"), help: "eyes", y: 1 / 3 },
    gaze: { label: t("視線の先に余白"), guide: t("視線の先に余白を残しましょう"), help: "gaze", y: 1 / 3 },
  },
  food: {
    plate: { label: t("皿全体"), guide: t("真上から、皿全体を中央に"), help: "food", x: 0.5, y: 0.5 },
    detail: { label: t("高さ・断面"), guide: t("斜めから高さや断面を見せましょう"), help: "food", x: 0.5 },
    thirds: { label: t("左寄せ"), guide: t("左の線に寄せ、右に余白を残しましょう"), mirroredGuide, help: "food", x: 1 / 3 },
  },
  object: {
    center: { label: t("中央"), guide: t("中央に置き、周りに余白を残しましょう"), help: "position", x: 0.5 },
    left: { label: t("左寄せ"), guide: t("左の線に寄せ、右に余白を残しましょう"), mirroredGuide, help: "position", x: 1 / 3 },
    right: { label: t("右寄せ"), guide: t("右の線に寄せ、左に余白を残しましょう"), mirroredGuide, help: "position", x: 2 / 3 },
  },
  plush: {
    subject: { label: t("ぬいを主役に"), guide: t("ぬいの目の高さで中央に収めましょう"), help: "plush", x: 0.5, y: 0.5 },
    place: { label: t("場所も見せる"), guide: t("ぬいを下の線に置き、景色も入れましょう"), help: "plush", y: 2 / 3 },
  },
  landscape: {
    sky: { label: t("空を広く"), guide: t("水平線を下の線に合わせ、空を広く"), help: "landscape", y: 2 / 3 },
    ground: { label: t("地上を広く"), guide: t("水平線を上の線に合わせ、地上を広く"), help: "landscape", y: 1 / 3 },
    reflection: { label: t("水面の反射"), guide: t("水面の境目を中央に合わせましょう"), help: "landscape", y: 0.5 },
  },
};

// In automatic mode, a well-placed subject gets the tip for its kind. The advice guide has a section for each kind.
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

function nearbySubject(first, second) {
  if (!first || !second) return first === second;
  return Math.abs(first.left - second.left) < 0.12
    && Math.abs(first.top - second.top) < 0.12
    && Math.abs(first.width - second.width) < 0.15
    && Math.abs(first.height - second.height) < 0.15;
}

// Average nearby positions over a few checks, so a jittering frame does not flip the advice.
function steadySubject(previous, subject) {
  if (!previous || !subject || previous.kind !== subject.kind || !nearbySubject(previous, subject)) return subject;
  const steady = { ...subject };
  for (const side of ["left", "top", "width", "height"]) steady[side] = (previous[side] + subject[side]) / 2;
  return steady;
}

// Detected kinds that count as an object to photograph.
const objectKinds = ["phone", "goods", "drink", "plant"];

// The detector takes many toys shaped like people for a person.
const plushKinds = ["plush", "person"];

// Which outline to look for: the chosen subject, or whatever stands out when no known kind is found.
function outlineRequest(genre, point) {
  if (point) return { point };
  if (genre === "object") return { besides: objectKinds };
  if (genre === "plush") return { besides: plushKinds, clear: true, alone: true };
  return genre === "auto" ? { clear: true } : null;
}

// Someone at least this tall compared with the tallest person, or face, belongs to the group.
const groupShare = 0.6;

// Someone, or an animal, at least this tall compared with the main person may be meant to stay in the picture.
const companyShare = 0.35;

// Someone cut off by the side of the picture, with less than half the width of the largest person inside it,
// only happens to be there.
function isBystander(person, main) {
  const { left, right } = edgeSpace(person);
  return Math.min(left, right) < 0.02 && person.width < main.width / 2;
}

function withoutBystanders(subjects) {
  const inside = subjects.filter((subject) => {
    const { left, right } = edgeSpace(subject);
    return subject.kind === "person" && Math.min(left, right) >= 0.02;
  });
  if (!inside.length) return subjects;
  const main = inside.reduce((largest, person) =>
    person.width * person.height > largest.width * largest.height ? person : largest);
  return subjects.filter((subject) => subject.kind !== "person" || !isBystander(subject, main));
}

function frameAround(group) {
  const left = Math.min(...group.map((subject) => subject.left));
  const top = Math.min(...group.map((subject) => subject.top));
  return {
    confidence: Math.max(...group.map(({ confidence }) => confidence)),
    left,
    top,
    width: Math.max(...group.map((subject) => subject.left + subject.width)) - left,
    height: Math.max(...group.map((subject) => subject.top + subject.height)) - top,
  };
}

// People of about the same size are photographed together, so one frame around all of them is the subject.
// Much smaller people are passers-by.
function groupPeople(detected) {
  const subjects = withoutBystanders(detected);
  const people = subjects.filter(({ kind }) => kind === "person");
  const tallest = Math.max(...people.map(({ height }) => height));
  const group = people.filter(({ height }) => height >= tallest * groupShare);
  if (group.length < 2) return subjects;
  const everyone = { ...frameAround(group), kind: "person", people: group.length };
  return [everyone, ...subjects.filter(({ kind }) => kind !== "person")];
}

// Note on which sides of the main person others are left. Turning away from them would push them out of the picture.
function withCompany(main, detected) {
  if (main?.kind !== "person") return main;
  const right = main.left + main.width;
  const bottom = main.top + main.height;
  const others = withoutBystanders(detected)
    .filter(({ kind, height }) => ["person", "animal"].includes(kind) && height >= main.height * companyShare)
    .map(({ left, top, width, height }) => ({ x: left + width / 2, y: top + height / 2 }));
  return {
    ...main,
    company: {
      left: others.some(({ x }) => x < main.left),
      right: others.some(({ x }) => x > right),
      above: others.some(({ y }) => y < main.top),
      below: others.some(({ y }) => y > bottom),
    },
  };
}

// Toys photographed together get one frame. A person counts only without a toy, and is then taken for one.
function plushSubject(subjects) {
  const toys = plushKinds.map((kind) => subjects.filter((subject) => subject.kind === kind)).find(({ length }) => length);
  if (!toys) return null;
  const tallest = Math.max(...toys.map(({ height }) => height));
  return { ...frameAround(toys.filter(({ height }) => height >= tallest * groupShare)), kind: "plush" };
}

// Pick one detected candidate, or one group of people, for the chosen genre. None when two are equally likely.
function mainSubject(subjects, genre, intent) {
  if (genre === "plush") return plushSubject(subjects);
  let relevant = groupPeople(subjects).filter(({ kind }) => genre === "auto" || ({
    person: kind === "person",
    food: ["food", "dish", "drink"].includes(kind),
    object: [...objectKinds, "main"].includes(kind),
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

function lumaValues(pixels) {
  const luma = new Float32Array(pixels.length / 4);
  for (let i = 0; i < luma.length; i += 1) {
    luma[i] = luminance(pixels[4 * i], pixels[4 * i + 1], pixels[4 * i + 2]);
  }
  return luma;
}

// Provisional display-space values for the video preview, not exposure measurements.
function measureLight(pixels, width, height) {
  const luma = lumaValues(pixels);
  const clipped = new Uint8Array(luma.length);
  let total = 0;
  let centerTotal = 0;
  let centerCount = 0;
  let brightCount = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const point = y * width + x;
      total += luma[point];
      if (luma[point] >= 236) brightCount += 1;
      clipped[point] = Number(Math.min(pixels[4 * point], pixels[4 * point + 1], pixels[4 * point + 2]) >= 251);
      if (x >= width / 4 && x < width * 3 / 4 && y >= height / 4 && y < height * 3 / 4) {
        centerTotal += luma[point];
        centerCount += 1;
      }
    }
  }
  const [region] = foregroundRegions(clipped, width, height);
  return {
    mean: total / luma.length,
    center: centerTotal / centerCount,
    surroundings: (total - centerTotal) / (luma.length - centerCount),
    brightShare: brightCount / luma.length,
    // The largest area without any detail left.
    clipped: region ? {
      share: region.area / luma.length,
      left: region.left / width,
      top: region.top / height,
      width: (region.right - region.left) / width,
      height: (region.bottom - region.top) / height,
    } : null,
  };
}

// How much of an area still changes once its fine texture is averaged away. Grass, gravel and water turn even,
// while separate things such as shelves, cars and other people stay apart.
function measureVariety(pixels, width, height, points) {
  const reach = 2;
  const apart = 2 * reach + 1;
  const included = new Uint8Array(width * height);
  for (const point of points) included[point] = 1;
  const averages = new Float32Array(width * height * 4);
  for (const point of points) {
    const x = point % width;
    const y = Math.floor(point / width);
    const total = [0, 0, 0];
    let count = 0;
    for (let row = Math.max(0, y - reach); row <= Math.min(height - 1, y + reach); row += 1) {
      for (let column = Math.max(0, x - reach); column <= Math.min(width - 1, x + reach); column += 1) {
        const near = row * width + column;
        if (!included[near]) continue;
        for (let channel = 0; channel < 3; channel += 1) total[channel] += pixels[4 * near + channel];
        count += 1;
      }
    }
    for (let channel = 0; channel < 3; channel += 1) averages[4 * point + channel] = total[channel] / count;
  }
  let pairs = 0;
  let different = 0;
  const compare = (first, second) => {
    if (!included[second]) return;
    pairs += 1;
    if (colorGap(averages, 4 * first, 4 * second) > 40) different += 1;
  };
  for (const point of points) {
    if (point % width + apart < width) compare(point, point + apart);
    if (point + apart * width < included.length) compare(point, point + apart * width);
  }
  return pairs ? different / pairs : 0;
}

// Whether at least `share` of the points have nearly the color of one pixel.
function isColorAmong(pixels, point, points, reach, share) {
  const [red, green, blue] = [pixels[4 * point], pixels[4 * point + 1], pixels[4 * point + 2]];
  let missing = points.length * share;
  for (const other of points) {
    if (Math.abs(pixels[4 * other] - red) < reach && Math.abs(pixels[4 * other + 1] - green) < reach
      && Math.abs(pixels[4 * other + 2] - blue) < reach) {
      missing -= 1;
      if (missing <= 0) return true;
    }
  }
  return false;
}

// How light the lightest parts of the subject itself are. Its frame also shows the background, such as the sky
// behind a person, so leave out the light pixels that look like the surroundings, and the blurred edge next to them.
// Null when too little is left to tell.
function lightestPart(pixels, luma, width, inside, around, aroundMean) {
  const background = new Set(inside.filter((point) =>
    luma[point] > aroundMean * 0.6 && isColorAmong(pixels, point, around, 24, 0.03)));
  const own = inside.filter((point) => ![point, point - 1, point + 1, point - width, point + width]
    .some((near) => background.has(near))).map((point) => luma[point]).sort((first, second) => first - second);
  return own.length <= inside.length * 0.15 ? null : own[Math.floor(own.length * 0.9)];
}

// Compare the subject's frame with the area right around it.
function measureSubject(pixels, width, height, subject) {
  const luma = lumaValues(pixels);
  const left = subject.left * width;
  const top = subject.top * height;
  const right = left + subject.width * width;
  const bottom = top + subject.height * height;
  const within = (x, y, sideways, upright) => x >= left - sideways && x < right + sideways
    && y >= top - upright && y < bottom + upright;
  const marginX = (right - left) * 0.4;
  const marginY = (bottom - top) * 0.4;
  const inside = [];
  const core = [];
  const around = [];
  let edges = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const point = y * width + x;
      if (within(x, y, 0, 0)) {
        inside.push(point);
        // The corners of the frame usually show the background.
        if (within(x, y, -(right - left) / 5, -(bottom - top) / 5)) core.push(point);
      } else if (!within(x, y, 1.5, 1.5) && within(x, y, marginX + 1.5, marginY + 1.5)) {
        around.push(point);
        const across = x + 1 < width ? Math.abs(luma[point] - luma[point + 1]) : 0;
        const down = y + 1 < height ? Math.abs(luma[point] - luma[point + width]) : 0;
        if (Math.max(across, down) > 26) edges += 1;
      }
    }
  }
  // Too little is visible of the subject or its surroundings to compare them.
  if (core.length < 20 || around.length < 120) return null;

  const channelMean = (points, channel) => points.reduce((sum, point) => sum + pixels[4 * point + channel], 0) / points.length;
  const aroundMean = around.reduce((sum, point) => sum + luma[point], 0) / around.length;
  const levels = inside.map((point) => luma[point]).sort((first, second) => first - second);
  const shareAmong = (points, others) => points.filter((point) => isColorAmong(pixels, point, others, 16, 0.05)).length / points.length;
  return {
    // The darkest parts of the frame. A subject that is dark all over has them, whatever shows behind it.
    darkest: levels[Math.floor(levels.length * 0.2)],
    // The lighter parts: dark clothes or hair alone do not make a subject dark.
    highlights: levels[Math.floor(levels.length * 0.85)],
    lightest: lightestPart(pixels, luma, width, inside, around, aroundMean),
    around: aroundMean,
    colorGap: Math.max(...[0, 1, 2].map((channel) =>
      Math.abs(channelMean(core, channel) - channelMean(around, channel)))),
    // How much of the subject has colors that are also around it, and the other way round.
    colorsAround: shareAmong(core, around),
    colorsInside: shareAmong(around, core),
    detail: edges / around.length,
    variety: measureVariety(pixels, width, height, around),
  };
}

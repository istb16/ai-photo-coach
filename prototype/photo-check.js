"use strict";

// Look closely at a photo once it is saved, without the time limit of the live picture.
// Everything is read from the photo on this device, and the photo itself is never changed.

// Things on a table are often photographed at an angle, so their lines say nothing about the horizon.
const tabletopKinds = ["food", "dish", "drink", "phone", "goods", "plush", "main"];
const wholePhoto = { left: 0, top: 0, width: 1, height: 1 };

// Move a frame or a face from shares of the photo to shares of one area of it.
function withinArea(item, area) {
  const place = ({ x, y }) => ({ x: (x - area.left) / area.width, y: (y - area.top) / area.height });
  const { x: left, y: top } = place({ x: item.left, y: item.top });
  const moved = { ...item, left, top, width: item.width / area.width, height: item.height / area.height };
  if (item.points) moved.points = item.points.map(place);
  return moved;
}

function fromArea(item, area) {
  return withinArea(item, {
    left: -area.left / area.width, top: -area.top / area.height, width: 1 / area.width, height: 1 / area.height,
  });
}

// The part of a frame that is inside the picture.
function visiblePart({ left, top, width, height }) {
  const right = Math.min(1, left + width);
  const bottom = Math.min(1, top + height);
  return { left: Math.max(0, left), top: Math.max(0, top), width: right - Math.max(0, left), height: bottom - Math.max(0, top) };
}

// How long something is, compared with the longest side of the photo.
function longestShare({ width, height }, size) {
  return Math.max(width * size.width, height * size.height) / Math.max(size.width, size.height);
}

// A guess is worth a closer look only where a photographer puts a small subject. Specks and things at
// the edge are part of the view. docs/verification/photo-review.md has the measurements.
function mayBeSubject(guess, size, genre) {
  if (!["person", "animal", "vehicle"].includes(guess.kind) || (genre !== "auto" && guess.kind !== genre)) return false;
  const share = longestShare(guess, size);
  const fromCenter = Math.max(Math.abs(guess.left + guess.width / 2 - 0.5), Math.abs(guess.top + guess.height / 2 - 0.5));
  return share >= 0.1 && share < 0.45 && fromCenter <= 0.35 && Math.min(...Object.values(edgeSpace(guess))) >= 0.01;
}

// Losing a sliver of the subject is not worth a suggestion.
function isCutOff(item) {
  const { width, height } = visiblePart(item);
  return width < item.width * 0.95 || height < item.height * 0.95;
}

// Someone or something passing by: much smaller than the subject, and leaving the picture at one side.
function strayAtEdge({ main, subjects }) {
  if (!main || !["person", "animal"].includes(main.kind)) return null;
  return subjects.find((other) => {
    if (other === main || !["person", "vehicle"].includes(other.kind)) return false;
    const { left, width, height } = visiblePart(other);
    const atSide = left < 0.01 || left + width > 0.99;
    const apart = other.left > main.left + main.width || other.left + other.width < main.left;
    return atSide && apart && width > 0.02 && width < 0.2 && height < main.height * 0.8;
  }) ?? null;
}

function rangeOf({ left, top, width, height }) {
  return { left: Math.max(0, left), top: Math.max(0, top), right: Math.min(1, left + width), bottom: Math.min(1, top + height) };
}

// Suggestions that need the saved photo. They replace the live ones of the same name.
//
//   when(photo)  Like `when` in camera-suggestions.js: 0 is fine, null cannot tell.
//   help         Like `help` in camera-suggestions.js, for suggestions that can take a retake.
//   fix(photo)   What to change to improve this same photo, or null when it takes a retake.
const photoSuggestions = {
  outsideFrame: {
    aim: "frame", effect: 2.2,
    // The photo has all of the subject, and only the chosen format cuts it.
    when: ({ whole, scene }) => !whole.main || Math.min(...Object.values(edgeSpace(whole.main))) < 0.01
      ? null : Number(isCutOff(scene.subject)),
    fix({ whole, size, ratio }) {
      const positions = positionShowing(rangeOf(whole.main), size.width, size.height, ratio);
      return positions
        ? { tool: "framing", label: t("枠をずらす"), change: { fit: "cover", position: (positions[0] + positions[1]) * 50 } }
        : { tool: "framing", label: t("全体を残す"), change: { fit: "contain" } };
    },
    text: ({ whole, size, ratio }) => positionShowing(rangeOf(whole.main), size.width, size.height, ratio)
      ? bilingual("主役の一部が枠の外にあります。枠をずらすと入ります。", "Part of your subject is outside the frame. Moving the frame brings it in.")
      : bilingual("主役の一部が枠の外にあります。余白を足すと全体が入ります。", "Part of your subject is outside the frame. Adding a margin shows all of it."),
    fixed: bilingual("枠に収まりました", "It fits in the frame"),
  },
  shake: {
    aim: "sharpness", effect: 1.9, help: "steady",
    when({ whole }) {
      const { sharpest, streaks } = whole;
      const streaked = streaks === null || streaks >= 1 ? 0 : certainty(1 - streaks, 0, 0.3);
      if (sharpest === null) return streaked || null;
      return Math.max(streaked, certainty(0.5 - sharpest, 0.05, 0.25));
    },
    text: ({ whole }) => whole.streaks !== null && whole.streaks < 1
      ? bilingual("カメラが動いて、全体がぶれています。撮り直すなら、脇を締めて、スマホを動かさずに撮りましょう。",
        "The camera moved and the whole photo is blurred. To retake, tuck in your elbows and keep the phone still.")
      : bilingual("全体がぼけているか、ぶれています。撮り直すなら、脇を締めて、主役がはっきり見えてから撮りましょう。",
        "The whole photo looks blurry. To retake, tuck in your elbows and wait until your subject looks sharp."),
    fixed: bilingual("はっきり写りました", "The photo is sharp now"),
  },
  focus: {
    aim: "sharpness", effect: 1.8, help: "focus",
    when({ whole }) {
      const { sharpest, subjectSharpest } = whole;
      if (sharpest === null || subjectSharpest === null) return null;
      return subjectSharpest < 0.5 && sharpest - subjectSharpest > 0.2 ? 0.9 : 0;
    },
    text: () => bilingual("主役より、ほかの場所にピントが合っています。撮り直すなら、主役がはっきり見えてから撮りましょう。",
      "The focus is not on your subject. To retake, wait until your subject looks sharp."),
    fixed: bilingual("主役がはっきり写りました", "Your subject is sharp now"),
  },
  tilt: {
    aim: "level", effect: 1,
    when({ lean }) {
      if (lean === null || Math.abs(lean) > 10) return null;
      return certainty(Math.abs(lean), 2, 6);
    },
    fix: ({ lean, angle }) => ({
      tool: "level", label: t("水平を直す"), change: { angle: clamp(Math.round((angle - lean) * 10) / 10, -15, 15) },
    }),
    text: () => bilingual("少し傾いています。水平に直せます。", "The photo is slightly tilted. You can level it."),
    fixed: bilingual("水平になりました", "It's level now"),
  },
  dark: {
    aim: "light", effect: 1,
    when({ scene, whole }) {
      if (scene.exposureChanged) return null;
      const { mean } = scene.light;
      if (mean >= 62) return 0;
      // Night skies, lamps, fires and silhouettes need the dark around them.
      const { comparison } = scene;
      if (!whole.main || !comparison || comparison.around > comparison.highlights + 20) return null;
      return whole.brightest > 150 || mean < 12 ? null : certainty(62 - mean, 0.1, 30);
    },
    fix: ({ scene }) => ({
      tool: "brightness", label: t("明るくする"),
      change: { brightness: clamp(Math.round((90 - scene.light.mean) / (255 - scene.light.mean) * 100), 5, 30) },
    }),
    text: () => bilingual("暗めに写っています。少し明るくできます。", "The photo is a bit dark. You can brighten it a little."),
    fixed: bilingual("明るくなりました", "It's brighter now"),
  },
  stray: {
    aim: "background", effect: 0.7, help: "background",
    when: ({ scene, stray }) => !scene.subject ? null : stray ? 0.8 : 0,
    fix({ whole, stray, size, ratio, view }) {
      if (view === wholePhoto) return null;
      // Move the frame only as far as needed, and only while all of the subject stays in it.
      const positions = positionShowing(rangeOf(whole.main), size.width, size.height, ratio);
      const { left, width } = fromArea(stray, view);
      const free = 1 - view.width;
      if (!positions || free <= 0) return null;
      const start = stray.left < 0.5 ? left + width + 0.005 : left - view.width - 0.005;
      const position = start / free;
      return position < positions[0] || position > positions[1] ? null
        : { tool: "framing", label: t("枠をずらす"), change: { fit: "cover", position: position * 100 } };
    },
    text: (photo) => photoSuggestions.stray.fix(photo)
      ? bilingual("端に別のものが写っています。枠をずらすと外せます。", "Something else shows at the edge. Moving the frame leaves it out.")
      : bilingual("端に別のものが写っています。撮り直すなら、枠に入らない向きを試しましょう。",
        "Something else shows at the edge. To retake, try an angle that leaves it out."),
    fixed: bilingual("端がすっきりしました", "The edges are clear now"),
  },
};

// Looks that a finished photo often has on purpose. The camera's own guidance still applies to a photo it guided.
function isDeliberate(name, { subject, light }, { guided }) {
  // Products and small things are often shown on plain white.
  if (["bright", "backlit"].includes(name)) return light.clipped?.share > 0.3;
  if (guided) return false;
  // A dark figure against the light is often a silhouette on purpose.
  if (["left", "right", "up", "down", "closer", "headWide", "shade"].includes(name)) return true;
  // The same goes for a group, unless exactly one end is cut.
  if (name === "groupEdge") return Boolean(subject) && !isGroupAtSide(subject, 0.01);
  // A close picture is cut on several sides, and a near miss is no mistake once the photo is taken.
  return name === "edge" && Boolean(subject) && Object.values(edgeSpace(subject)).filter((space) => space < 0.01).length !== 1;
}

const photoCheck = (() => {
  const results = new WeakMap();
  const waiting = [];
  let current = null;
  let paused = false;
  let onChange = () => {};

  function drawn(picture, size, longestSide) {
    const canvas = document.createElement("canvas");
    Object.assign(canvas, limitedSize(size.width, size.height, longestSide));
    canvas.getContext("2d", { willReadFrequently: true }).drawImage(picture, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function lumaOf(canvas) {
    return lumaValues(canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data);
  }

  // Look again at the area around something small, which the detector sees larger there.
  async function lookCloser(image, size, item, finds, detector) {
    const side = Math.max(item.width * size.width, item.height * size.height) * 2.5;
    const width = Math.min(size.width, side);
    const height = Math.min(size.height, side);
    const left = clamp((item.left + item.width / 2) * size.width - width / 2, 0, size.width - width);
    const top = clamp((item.top + item.height / 2) * size.height - height / 2, 0, size.height - height);
    const area = { left: left / size.width, top: top / size.height, width: width / size.width, height: height / size.height };
    const closer = await detector.find(image, [left, top, width, height], finds);
    return {
      subject: closer.subjects.filter(({ kind }) => kind === item.kind).map((subject) => fromArea(subject, area))
        .find((subject) => nearbySubject(subject, item)),
      faces: closer.faces.map((face) => fromArea(face, area)),
    };
  }

  // Keep the uncertain guesses that a closer look confirms.
  async function confirmGuesses(image, size, guesses, genre, finds, detector) {
    const subjects = [];
    const faces = [];
    for (const guess of guesses.filter((item) => mayBeSubject(item, size, genre)).slice(0, 4)) {
      const x = guess.left + guess.width / 2;
      const y = guess.top + guess.height / 2;
      if (subjects.some(({ left, top, width, height }) => x > left && x < left + width && y > top && y < top + height)) continue;
      const closer = await lookCloser(image, size, guess, finds, detector);
      if (!closer.subject) continue;
      subjects.push(closer.subject);
      faces.push(...closer.faces);
    }
    return { subjects, faces };
  }

  // Look at the whole photo first, then closer at a small subject, or at guesses when nothing is certain.
  async function findSubjects(image, size, { genre, intent, point }, detector) {
    const findsFaces = genre === "auto" || genre === "person";
    const finds = { findsFaces, findsFood: genre === "food" };
    await detector.start();
    // An object may have no known kind. In automatic mode, what stands out may just be part of a view.
    const outline = genre === "object" ? outlineRequest(genre, point) : null;
    const found = await detector.find(image, [0, 0, size.width, size.height], { ...finds, findsGuesses: findsFaces, outline });
    let { subjects, faces } = found;
    if (found.outline) return { subjects: [...subjects, { ...found.outline, kind: "main", confidence: 1 }], faces: [] };
    const main = mainSubject(subjects, genre, intent);
    if (main && longestShare(main, size) < 0.4) {
      const closer = await lookCloser(image, size, main, finds, detector);
      const again = closer.subject;
      if (again) subjects = subjects.map((subject) => subject === main ? { ...again, confidence: Math.max(again.confidence, main.confidence) } : subject);
      if (closer.faces.length) faces = closer.faces;
    } else if (!subjects.length) {
      ({ subjects, faces } = await confirmGuesses(image, size, found.guesses, genre, finds, detector));
    }
    return { subjects, faces: facesOfPeople(faces, subjects) };
  }

  // Read what the camera reads from a small sample of one area.
  function sampleArea(picture, area) {
    const sample = document.createElement("canvas");
    [sample.width, sample.height] = [48, 64];
    const drawing = sample.getContext("2d", { willReadFrequently: true });
    drawing.drawImage(picture, area.left * picture.width, area.top * picture.height,
      area.width * picture.width, area.height * picture.height, 0, 0, 48, 64);
    return drawing.getImageData(0, 0, 48, 64).data;
  }

  // Compare the subject with its surroundings, when a suggestion may depend on it.
  async function compareSubject(image, size, small, { genre, intent, exposureChanged = false }, { subjects, faces }, detector) {
    const subject = mainSubject(subjects, genre, intent);
    if (!subject) return undefined;
    const pixels = sampleArea(small, wholePhoto);
    const scene = {
      genre, subject, faces: subject.kind === "person" ? faces : [], light: measureLight(pixels, 48, 64),
      comparison: measureSubject(pixels, 48, 64, subject), exposureChanged,
    };
    return needsOutline(scene) ? detector.compare(image, [0, 0, size.width, size.height], subject) : undefined;
  }

  // Close the worker that the camera left for this photo, when the photo is not going to use it.
  function dropHandover(context) {
    context.handover?.worker.terminate();
    context.handover = null;
  }

  async function examine(job) {
    const { source, context } = job;
    const resource = openImage(source);
    // Let taps and drawing go first between the longer steps, and give up once the camera or a newer photo takes over.
    const nextStep = async () => {
      await new Promise((resolve) => { setTimeout(resolve); });
      if (current !== job) throw new Error("Stopped");
    };
    try {
      await resource.image.decode();
      await nextStep();
      const { image } = resource;
      const size = { width: image.naturalWidth, height: image.naturalHeight };
      const picture = drawn(image, size, 1024);
      const luma = lumaOf(picture);
      const blocks = measureSharpness(luma, picture.width, picture.height);
      const brightest = luma.slice().sort()[Math.floor(luma.length * 0.995)];
      await nextStep();
      const streaks = measureStreaks(luma, picture.width, picture.height);
      await nextStep();
      const half = drawn(picture, picture, 512);
      const lean = measureLean(lumaOf(half), half.width, half.height);
      const small = drawn(picture, picture, 256);
      let seen = null;
      let sides;
      if (context.findsSubjects) {
        try {
          job.detector = createPhotoDetector(context.handover);
          context.handover = null;
          seen = await findSubjects(image, size, context, job.detector);
          sides = await compareSubject(image, size, small, context, seen, job.detector);
        } catch {
          // Without detection, light, tilt and sharpness still count.
        } finally {
          job.detector?.close();
        }
      }
      return { context, size, blocks, streaks, brightest, lean, seen, sides, small };
    } finally {
      dropHandover(context);
      releaseImage(resource);
    }
  }

  async function run() {
    if (current || paused || !waiting.length) return;
    const job = { ...waiting[0] };
    current = job;
    let result = null;
    try {
      result = await examine(job);
    } catch {
      // A photo that cannot be read gets no suggestions.
    }
    if (current !== job) return;
    current = null;
    waiting.splice(waiting.findIndex(({ source }) => source === job.source), 1);
    results.set(job.source, result);
    onChange(job.source);
    run();
  }

  function stop() {
    if (!current) return;
    const { detector, context } = current;
    current = null;
    detector?.close();
    dropHandover(context);
  }

  // The latest photo goes first. `context` has the subject and composition chosen for it.
  function check(source, context) {
    if (state(source) !== "none") {
      dropHandover(context);
      return;
    }
    waiting.unshift({ source, context });
    stop();
    run();
  }

  // The camera needs the device's power for its own detection.
  function pause() {
    paused = true;
    stop();
  }

  function resume() {
    paused = false;
    run();
  }

  function state(source) {
    if (results.has(source)) return "done";
    return waiting.some((job) => job.source === source) ? "waiting" : "none";
  }

  function visibleArea(size, { fit, position, ratio }) {
    if (fit !== "cover") return wholePhoto;
    const [x, y, width, height] = coverFrame(size.width, size.height, ratio, position / 100);
    if (width > size.width - 1 && height > size.height - 1) return wholePhoto;
    return { left: x / size.width, top: y / size.height, width: width / size.width, height: height / size.height };
  }

  // Everything the suggestions read, for the part of the photo that the chosen format shows.
  function describe({ context, size, blocks, streaks, brightest, lean, seen, sides, small }, framing, adjustments) {
    const { genre, intent, tilt = null, exposureChanged = false } = context;
    const view = visibleArea(size, framing);
    const pixels = sampleArea(small, view);
    const main = seen && mainSubject(seen.subjects, genre, intent);
    const subject = main && withinArea(withCompany(main, seen.subjects), view);
    const people = !main || main.kind === "person";
    const faces = seen?.faces.length && people ? mainFaces(seen.faces).map((face) => withinArea(face, view)) : [];
    const subjects = (seen?.subjects ?? []).map((item) => item === main ? subject : withinArea(item, view))
      .filter((item) => { const { width, height } = visiblePart(item); return width > 0 && height > 0; });
    const inMain = ({ x, y }) => x > main.left && x < main.left + main.width && y > main.top && y < main.top + main.height;
    // The sensor knows the real horizon. The picture only shows lines, which can lean on purpose.
    const leaning = tilt ?? (tabletopKinds.includes(main?.kind) || genre === "food" || genre === "plush" ? null : lean);
    return {
      size, view, ratio: framing.ratio, angle: adjustments.angle,
      lean: leaning === null ? null : leaning + adjustments.angle,
      whole: {
        main, brightest, streaks, sharpest: sharpestPart(blocks), subjectSharpest: main ? sharpestPart(blocks.filter(inMain)) : null,
      },
      stray: subject && strayAtEdge({ main: subject, subjects }),
      scene: {
        genre, intent, preset: compositionPresets[genre]?.[intent], subject, faces,
        light: measureLight(pixels, 48, 64),
        comparison: subject && measureSubject(pixels, 48, 64, visiblePart(subject)),
        sides,
        tilt: null, shake: null, exposureChanged: exposureChanged || adjustments.brightness !== 0,
      },
    };
  }

  // Judge every suggestion for one photo as it is framed and adjusted now. Null until it has been checked.
  function review(source, framing, adjustments) {
    const result = results.get(source);
    if (!result) return null;
    const photo = describe(result, framing, adjustments);
    const { context } = result;
    const judged = {};
    for (const [name, { when }] of Object.entries(suggestions)) {
      judged[name] = name in photoSuggestions || isDeliberate(name, photo.scene, context) ? null : when(photo.scene, false);
    }
    for (const [name, { when }] of Object.entries(photoSuggestions)) judged[name] = when(photo);
    if (judged.outsideFrame) {
      for (const [name, { aim }] of Object.entries(suggestions)) if (aim === "frame") judged[name] = null;
    }
    const findings = Object.entries(judged).filter(([, sure]) => sure).map(([name, sure]) => {
      const own = photoSuggestions[name];
      const { aim, effect, after, help } = own ?? suggestionFor(name, context.mirrored);
      return { name, aim, score: sure * effect, text: own ? own.text(photo) : after, fix: own?.fix?.(photo) ?? null, help };
    });
    // One suggestion for each aim is enough: following it changes the others.
    const best = new Map();
    for (const finding of findings.sort((first, second) => second.score - first.score)) {
      if (!best.has(finding.aim)) best.set(finding.aim, finding);
    }
    return { judged, findings: [...best.values()].slice(0, 3) };
  }

  return { check, pause, resume, state, review, onChange: (listener) => { onChange = listener; } };
})();

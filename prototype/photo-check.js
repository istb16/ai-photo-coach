"use strict";

// Look closely at a photo once it is saved, without the time limit of the live picture.
// Everything is read from the photo on this device, and the photo itself is never changed.
const photoCheck = (() => {
  // Below this middle brightness, the edges alone often do not show that the camera moved.
  const darkPhoto = 80;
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
      const brightest = valueAtShare(luma, 0.995);
      await nextStep();
      const streaks = measureStreaks(luma, picture.width, picture.height);
      await nextStep();
      const half = drawn(picture, picture, 512);
      const lean = measureLean(lumaOf(half), half.width, half.height);
      const small = drawn(picture, picture, 256);
      let seen = null;
      let sides;
      let blur = null;
      if (context.findsSubjects) {
        try {
          job.detector = createPhotoDetector(context.handover);
          context.handover = null;
          seen = await photoSubjects.find(image, size, context, job.detector);
          sides = await photoSubjects.compare(image, size, small, context, seen, job.detector);
          if (valueAtShare(luma, 0.5) < darkPhoto) blur = await job.detector.measureBlur(luma, picture.width, picture.height);
        } catch {
          // Without detection, light, tilt and sharpness still count.
        } finally {
          job.detector?.close();
        }
      }
      return { context, size, blocks, streaks, blur, brightest, lean, seen, sides, small };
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

  // What the photo shows, for the look that suits it. Null until it has been checked, or when nothing was looked for.
  function content(source) {
    const result = results.get(source);
    if (!result) return null;
    const { context: { genre, intent }, seen } = result;
    if (!seen) return genre === "landscape" ? { kind: "view", area: null, hasPeople: false } : null;
    const main = mainSubject(seen.subjects, genre, intent);
    return {
      kind: main?.kind ?? (seen.subjects.length ? "other" : "view"), area: main ?? null,
      hasPeople: seen.faces.length > 0 || seen.subjects.some(({ kind }) => kind === "person"),
    };
  }

  function visibleArea(size, { fit, position, ratio }) {
    if (fit !== "cover") return wholePhoto;
    const [x, y, width, height] = coverFrame(size.width, size.height, ratio, position / 100);
    if (width > size.width - 1 && height > size.height - 1) return wholePhoto;
    return { left: x / size.width, top: y / size.height, width: width / size.width, height: height / size.height };
  }

  // Everything the suggestions read, for the part of the photo that the chosen format shows.
  function describe({ context, size, blocks, streaks, blur, brightest, lean, seen, sides, small }, framing, adjustments) {
    const { genre, intent, tilt = null, exposureChanged = false } = context;
    const view = visibleArea(size, framing);
    const pixels = samplePicture(small, view);
    const main = seen && mainSubject(seen.subjects, genre, intent);
    const subject = main && withinArea(withCompany(main, seen.subjects), view);
    const people = !main || main.kind === "person";
    const faces = seen?.faces.length && people ? mainFaces(seen.faces).map((face) => withinArea(face, view)) : [];
    const subjects = (seen?.subjects ?? []).map((item) => item === main ? subject : withinArea(item, view))
      .filter((item) => { const { width, height } = visiblePart(item); return width > 0 && height > 0; });
    const inMain = ({ x, y }) => x > main.left && x < main.left + main.width && y > main.top && y < main.top + main.height;
    // The sensor knows the real horizon. The picture only shows lines, which can lean on purpose.
    // In automatic mode, an unnamed subject is often a flower or a building, not something on a table.
    const onTable = tabletopKinds.includes(main?.kind) && !(genre === "auto" && main.kind === "main");
    const leaning = tilt ?? (onTable || genre === "food" || genre === "plush" ? null : lean);
    return {
      size, view, ratio: framing.ratio, angle: adjustments.angle,
      lean: leaning === null ? null : leaning + adjustments.angle,
      whole: {
        main, brightest, streaks, blur, sharpest: sharpestPart(blocks), subjectSharpest: main ? sharpestPart(blocks.filter(inMain)) : null,
      },
      stray: subject && strayAtEdge({ main: subject, subjects }),
      scene: {
        genre, intent, preset: compositionPresets[genre]?.[intent], subject, faces,
        light: measureLight(pixels, sampleWidth, sampleHeight),
        comparison: subject && measureSubject(pixels, sampleWidth, sampleHeight, visiblePart(subject)),
        sides,
        tilt: null, shake: null, exposureChanged: exposureChanged || adjustments.brightness !== 0 || adjustments.look !== "none",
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

  return { check, pause, resume, state, content, review, onChange: (listener) => { onChange = listener; } };
})();

"use strict";

// Repair old photos and take things out of any photo, with models that load when they are first used.
//
// What was filled is kept as small pictures that lie over the photo. Faded light is brought back and color is added
// while drawing, so that their controls answer at once.
const photoRepair = (() => {
  const none = { repair: { scratches: false, fade: false, colors: false, amount: 100 }, erased: [] };
  // Working sizes, in pixels on the longest side.
  const scratchSize = 1024;
  const erasedSize = 640;
  // What was erased is then copied again at this size, from the photo itself.
  const sharpSize = 2048;
  // The model that finds shadows looks at a square of this many pixels.
  const shadowSize = 128;
  const colorSize = 1024;
  const marksSize = 1024;
  // The scratch model expects this on the shortest side.
  const scratchInput = 512;
  // The worker stays ready between two steps, and leaves the memory soon after the last one.
  const idleTime = 20000;
  // A worker that stops answering must not hold up saving for good. Files that arrived by then stay in the browser.
  const longestWait = 120000;
  const states = new WeakMap();
  const numbers = new WeakMap();
  const jobs = [];
  let count = 0;
  let worker = null;
  let idleTimer;
  let repairedCopy = null;
  let tonedCopy = null;
  let onChange = () => {};

  // `marks` and `scratches` belong together: where the damage is, and what was put there.
  function stateOf(item) {
    if (!states.has(item)) states.set(item, { marks: null, scratches: null, colors: null, hasColor: null, failure: null });
    return states.get(item);
  }

  function changes({ repair = none.repair, erased = none.erased } = {}) {
    return Boolean(repair.scratches || repair.fade || repair.colors || erased.length);
  }

  function numberOf(patch) {
    if (!numbers.has(patch)) numbers.set(patch, count += 1);
    return numbers.get(patch);
  }

  function closeWorker() {
    clearTimeout(idleTimer);
    worker?.terminate();
    worker = null;
  }

  async function ask(job, message, buffers) {
    if (jobs[0] !== job) throw new Error("stopped");
    clearTimeout(idleTimer);
    worker ??= new Worker("repair-worker.js", { type: "module" });
    const asked = worker;
    return new Promise((resolve, reject) => {
      const settle = (act, value) => {
        clearTimeout(limit);
        asked.removeEventListener("message", receive);
        asked.removeEventListener("error", fail);
        act(value);
      };
      const receive = ({ data }) => data.type === "done" ? settle(resolve, data.buffer) : fail();
      const fail = () => settle(reject, new Error("failed"));
      const limit = setTimeout(fail, longestWait);
      asked.addEventListener("message", receive);
      asked.addEventListener("error", fail);
      job.stop = fail;
      asked.postMessage(message, buffers);
    });
  }

  function putPixels(buffer, width, height) {
    const { canvas, drawing } = createPixelCanvas(width, height);
    drawing.putImageData(new ImageData(new Uint8ClampedArray(buffer), width, height), 0, 0);
    return canvas;
  }

  // Places of patches are shares of the photo.
  function drawPatches(drawing, patches, width, height) {
    for (const { canvas, area: [x, y, across, down] } of patches) drawing.drawImage(canvas, x * width, y * height, across * width, down * height);
  }

  function patchesFor(item, { repair, erased }) {
    const scratches = repair.scratches ? stateOf(item).scratches : null;
    return scratches ? [scratches, ...erased] : erased;
  }

  // Circles around the eyes, which the model can take for chips in small photos.
  async function keepEyes(job, drawing, width, height) {
    faceFinder.look(job.item);
    while (faceFinder.isLooking(job.item)) await photoAdjustments.nextNews();
    const { naturalWidth, naturalHeight } = job.image;
    drawing.globalCompositeOperation = "destination-out";
    for (const points of faceFinder.result(job.item) ?? []) {
      for (const [outer, inner] of [[33, 133], [263, 362]]) {
        const [first, second] = [points[outer], points[inner]];
        const radius = 0.6 * Math.hypot(first.x - second.x, first.y - second.y) * width / naturalWidth;
        drawing.beginPath();
        drawing.arc((first.x + second.x) / 2 * width / naturalWidth, (first.y + second.y) / 2 * height / naturalHeight, radius, 0, 2 * Math.PI);
        drawing.fill();
      }
    }
    drawing.globalCompositeOperation = "source-over";
  }

  async function findMarks(job) {
    const { naturalWidth, naturalHeight } = job.image;
    // Very long photos are looked at a little smaller.
    const scale = Math.min(scratchInput / Math.min(naturalWidth, naturalHeight), 2 * scratchInput / Math.max(naturalWidth, naturalHeight));
    const [width, height] = [naturalWidth, naturalHeight].map((side) => Math.max(16, Math.round(side * scale / 16) * 16));
    const { drawing } = createPixelCanvas(width, height, "high");
    drawing.fillStyle = outputPaper;
    drawing.fillRect(0, 0, width, height);
    drawing.drawImage(job.image, 0, 0, width, height);
    const { data } = drawing.getImageData(0, 0, width, height);
    const gray = Uint8Array.from({ length: width * height }, (_, i) => 0.299 * data[4 * i] + 0.587 * data[4 * i + 1] + 0.114 * data[4 * i + 2]);
    const found = new Uint8Array(await ask(job, { type: "scratches", buffer: gray.buffer, width, height }, [gray.buffer]));
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < found.length; i += 1) if (found[i] > 127) pixels[4 * i + 3] = 255;
    const marks = createMarks(job.image);
    const painted = marks.getContext("2d");
    const mask = putPixels(pixels.buffer, width, height);
    // A mark covers its soft edge too. Small photos have little room for that.
    const reach = Math.min(naturalWidth, naturalHeight) > 300 ? 2 : 1;
    const step = Math.max(marks.width, marks.height) / 768;
    for (let x = -reach; x <= reach; x += 1) {
      for (let y = -reach; y <= reach; y += 1) painted.drawImage(mask, x * step, y * step, marks.width, marks.height);
    }
    await keepEyes(job, painted, marks.width, marks.height);
    return marks;
  }

  // A canvas to mark places of a photo on. Any color counts.
  function createMarks({ naturalWidth, naturalHeight }) {
    const { width, height } = limitedSize(naturalWidth, naturalHeight, marksSize);
    return createPixelCanvas(width, height, "high").canvas;
  }

  // The part of the marks that is used, as shares of the photo. Null when nothing is marked.
  function markedArea(marks) {
    const { width, height } = marks;
    const { data } = marks.getContext("2d").getImageData(0, 0, width, height);
    let [left, top, right, bottom] = [width, height, -1, -1];
    for (let y = 0, i = 3; y < height; y += 1) {
      for (let x = 0; x < width; x += 1, i += 4) {
        if (data[i] < 64) continue;
        left = Math.min(left, x);
        right = Math.max(right, x + 1);
        top = Math.min(top, y);
        bottom = y + 1;
      }
    }
    return right < 0 ? null : { left: left / width, top: top / height, right: right / width, bottom: bottom / height };
  }

  // The marked place and its surroundings, this many times as wide, in whole pixels of the photo. Half a pixel would blur them.
  function surroundings({ naturalWidth, naturalHeight }, { left, top, right, bottom }, times) {
    const side = Math.ceil(Math.max(256, times * Math.max((right - left) * naturalWidth, (bottom - top) * naturalHeight)));
    const width = Math.min(naturalWidth, side);
    const height = Math.min(naturalHeight, side);
    return [
      clamp(Math.round((left + right) / 2 * naturalWidth - width / 2), 0, naturalWidth - width),
      clamp(Math.round((top + bottom) / 2 * naturalHeight - height / 2), 0, naturalHeight - height), width, height,
    ];
  }

  // The pixels of one area of the photo with the patches from before, in the given size.
  function readArea({ image }, [x, y, across, down], patches, { width, height }) {
    const { drawing } = createPixelCanvas(width, height, "high");
    drawing.setTransform(width / across, 0, 0, height / down, -x * width / across, -y * height / down);
    drawing.drawImage(image, 0, 0);
    drawPatches(drawing, patches, image.naturalWidth, image.naturalHeight);
    return drawing.getImageData(0, 0, width, height).data.buffer;
  }

  // The marks together with the shadow or the reflection of what is marked. Null when there is none.
  async function addShadow(job, area) {
    const { image, marks, patches } = job;
    const size = { width: shadowSize, height: shadowSize };
    const [toMarksX, toMarksY] = [marks.width / image.naturalWidth, marks.height / image.naturalHeight];
    const both = createMarks(image);
    const painted = both.getContext("2d");
    painted.drawImage(marks, 0, 0);
    let isFound = false;
    // What the model misses from one distance, it often finds from another.
    for (const times of [1.9, 2.4, 3.1]) {
      const [x, y, across, down] = surroundings(image, area, times);
      const place = [x * toMarksX, y * toMarksY, across * toMarksX, down * toMarksY];
      const { drawing } = createPixelCanvas(shadowSize, shadowSize, "high");
      drawing.drawImage(marks, ...place, 0, 0, shadowSize, shadowSize);
      const { data } = drawing.getImageData(0, 0, shadowSize, shadowSize);
      const marked = Uint8Array.from({ length: shadowSize ** 2 }, (_, i) => data[4 * i + 3] >= 64 ? 1 : 0);
      const buffer = readArea(job, [x, y, across, down], patches, size);
      const found = new Uint8Array(await ask(job, { type: "shadow", buffer, marks: marked.buffer }, [buffer, marked.buffer]));
      if (!found.includes(1)) continue;
      isFound = true;
      const pixels = new Uint8ClampedArray(found.length * 4);
      found.forEach((isShadow, i) => { pixels[4 * i + 3] = isShadow * 255; });
      painted.drawImage(putPixels(pixels.buffer, shadowSize, shadowSize), ...place);
    }
    return isFound ? both : null;
  }

  // The part of a filled area that is used: what was marked, fading out just outside of it.
  function createPatch({ image }, [x, y, across, down], filled, { width, height }, shares, size) {
    const soft = boxAverage(shares, size.width, size.height, 1);
    const edges = new Uint8ClampedArray(shares.length * 4);
    let [left, top, right, bottom] = [size.width, size.height, 0, 0];
    soft.forEach((share, i) => {
      if (!share) return;
      edges[4 * i + 3] = 255 * Math.max(share, shares[i]);
      const [column, row] = [i % size.width, Math.floor(i / size.width)];
      [left, top] = [Math.min(left, column), Math.min(top, row)];
      [right, bottom] = [Math.max(right, column + 1), Math.max(bottom, row + 1)];
    });
    const [toLeft, toTop] = [Math.floor(left * width / size.width), Math.floor(top * height / size.height)];
    const used = { width: Math.ceil(right * width / size.width) - toLeft, height: Math.ceil(bottom * height / size.height) - toTop };
    const { canvas, drawing } = createPixelCanvas(used.width, used.height, "high");
    drawing.putImageData(new ImageData(new Uint8ClampedArray(filled), width, height), -toLeft, -toTop);
    drawing.globalCompositeOperation = "destination-in";
    drawing.drawImage(putPixels(edges.buffer, size.width, size.height), -toLeft, -toTop, width, height);
    return {
      canvas,
      area: [
        (x + toLeft * across / width) / image.naturalWidth, (y + toTop * down / height) / image.naturalHeight,
        used.width * across / width / image.naturalWidth, used.height * down / height / image.naturalHeight,
      ],
    };
  }

  // Fill what is marked in one area of the photo, on top of the patches from before. Null when there is nothing to fill.
  // The places to copy from are looked for at one size, and with `sharp`, copied at another.
  async function fill(job, marks, area, patches, { guided, size: largest, sharp = largest }) {
    const { naturalWidth, naturalHeight } = job.image;
    const [x, y, across, down] = area;
    const size = limitedSize(across, down, largest);
    const { width, height } = size;
    const mask = createPixelCanvas(width, height, "high");
    const [toMarksX, toMarksY] = [marks.width / naturalWidth, marks.height / naturalHeight];
    mask.drawing.drawImage(marks, x * toMarksX, y * toMarksY, across * toMarksX, down * toMarksY, 0, 0, width, height);
    const { data } = mask.drawing.getImageData(0, 0, width, height);
    const marked = Uint8Array.from({ length: width * height }, (_, i) => data[4 * i + 3] >= 64 ? 1 : 0);
    if (!marked.includes(1)) return null;
    // What is painted over often leaves a thin outline of the thing, or a gap between two strokes, which would spoil the filling.
    if (guided) {
      const reach = Math.max(2, Math.round(Math.max(width, height) * 0.007));
      const wide = boxAverage(Float32Array.from(marked), width, height, 2 * reach).map((share) => share > 1e-4 ? 1 : 0);
      marked.set(boxAverage(wide, width, height, reach).map((share) => share > 1 - 1e-4 ? 1 : 0));
    }
    const shares = Float32Array.from(marked);
    const message = { type: "fill", buffer: readArea(job, area, patches, size), marks: marked.buffer, ...size, guided };
    const buffers = [message.buffer, message.marks];
    const sharpest = limitedSize(across, down, sharp);
    if (sharpest.width > width || sharpest.height > height) {
      message.large = { buffer: readArea(job, area, patches, sharpest), ...sharpest };
      buffers.push(message.large.buffer);
    }
    const filled = await ask(job, message, buffers);
    if (!filled) throw new Error("full");
    return createPatch(job, area, filled, message.large ? sharpest : size, shares, size);
  }

  const work = {
    async scratches(job) {
      const state = stateOf(job.item);
      const marks = state.marks ?? await findMarks(job);
      const whole = [0, 0, job.image.naturalWidth, job.image.naturalHeight];
      const patch = await fill(job, marks, whole, [], { guided: false, size: scratchSize });
      Object.assign(state, { marks, scratches: patch ?? { canvas: createCanvas(1, 1), area: [0, 0, 1, 1], isEmpty: true } });
    },
    async erase(job) {
      const area = markedArea(job.marks);
      if (!area) return;
      const both = job.withShadow ? await addShadow(job, area) : null;
      const marks = both ?? job.marks;
      const patch = await fill(job, marks, surroundings(job.image, markedArea(marks), 2.6), job.patches, { guided: true, size: erasedSize, sharp: sharpSize });
      if (patch) job.onDone({ ...patch, hasShadow: Boolean(both) });
    },
    async colors(job) {
      const { naturalWidth, naturalHeight } = job.image;
      const { width, height } = limitedSize(naturalWidth, naturalHeight, colorSize);
      const { drawing } = createPixelCanvas(width, height, "high");
      drawing.drawImage(job.image, 0, 0, width, height);
      drawPatches(drawing, job.patches, width, height);
      const { buffer } = drawing.getImageData(0, 0, width, height).data;
      const colored = await ask(job, { type: "colors", buffer, width, height }, [buffer]);
      stateOf(job.item).colors = { version: job.version, canvas: putPixels(colored, width, height) };
    },
  };

  async function run() {
    const [job] = jobs;
    const resource = openImage(job.item);
    try {
      await resource.image.decode();
      job.image = resource.image;
      if (jobs[0] === job) await work[job.kind](job);
    } catch (error) {
      // A job that was dropped did not fail, and the worker may already belong to the next one.
      if (jobs[0] === job) {
        stateOf(job.item).failure = error.message === "full" ? "full" : "failed";
        closeWorker();
      }
    } finally {
      releaseImage(resource);
    }
    if (jobs[0] !== job) return;
    jobs.shift();
    next();
    onChange(job.item);
  }

  function next() {
    if (jobs.length) run();
    else if (worker) idleTimer = setTimeout(closeWorker, idleTime);
  }

  function drop(job) {
    const running = jobs[0] === job;
    jobs.splice(jobs.indexOf(job), 1);
    if (!running) return;
    closeWorker();
    job.stop?.();
    next();
  }

  function dropAll(matches) {
    // The one that runs goes last, so that none of the others starts in between.
    for (const job of jobs.filter(matches).reverse()) drop(job);
  }

  function add(job) {
    jobs.push(job);
    if (jobs.length === 1) run();
  }

  function request(item, kind, details = {}) {
    if (stateOf(item).failure || jobs.some((job) => job.item === item && job.kind === kind)) return;
    add({ item, kind, ...details });
  }

  // The photo with everything that was filled, and a version that tells it from others. Null when nothing was.
  function repaired(photo, { item, repair, erased }, scale) {
    if (!item) return null;
    if (repair.scratches && !stateOf(item).scratches) request(item, "scratches");
    const patches = patchesFor(item, { repair, erased }).filter(({ isEmpty }) => !isEmpty);
    const version = patches.map(numberOf).join();
    if (repair.colors && !findOwnColor(photo, item) && !isBusy(item) && stateOf(item).colors?.version !== version) request(item, "colors", { version, patches });
    if (!patches.length) return null;
    const needed = Math.min(1, scale);
    if (repairedCopy?.item !== item || repairedCopy.version !== version || repairedCopy.scale < needed * 0.98) {
      const width = Math.max(1, Math.round(photo.naturalWidth * needed));
      const height = Math.max(1, Math.round(photo.naturalHeight * needed));
      const picture = createPhotoCopy(width, height);
      const drawing = picture.getContext("2d");
      drawing.drawImage(photo, 0, 0, width, height);
      drawPatches(drawing, patches, width, height);
      repairedCopy = { item, version, scale: needed, picture };
    }
    return repairedCopy;
  }

  // Red, green, blue and light of points all over the photo, without the paper edge of a scan.
  function samplePoints(photo) {
    const { naturalWidth, naturalHeight } = photo;
    const pixels = samplePixels(photo, 128, [naturalWidth * 0.05, naturalHeight * 0.05, naturalWidth * 0.9, naturalHeight * 0.9]);
    const points = [];
    for (let i = 0; i < pixels.length; i += 4) {
      const [red, green, blue, opacity] = pixels.subarray(i, i + 4);
      if (opacity >= 128) points.push([red, green, blue, 0.299 * red + 0.587 * green + 0.114 * blue]);
    }
    return points;
  }

  // In a photo of one tone, the tint follows the light along a smooth curve. In color film it goes its own ways.
  function isOneTone(points) {
    if (!points.length) return true;
    const product = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
    const without = (values, parts) => parts.reduce((rest, part) => {
      const share = product(rest, part) / (product(part, part) || 1);
      return rest.map((value, i) => value - share * part[i]);
    }, values);
    const even = points.map(() => 1);
    const light = without(points.map((point) => point[3]), [even]);
    const curve = without(light.map((value) => value ** 2), [even, light]);
    const spread = (tints) => {
      const rest = without(tints, [even, light, curve]);
      return Math.sqrt(product(rest, rest) / rest.length);
    };
    return spread(points.map(([red, green]) => red - green)) + spread(points.map(([, green, blue]) => green - blue)) < 9;
  }

  // Where the darkest and brightest parts lie. Correcting each color by itself also takes away a tint, and with it some
  // of the color, so it goes only as far as the photo stays at least as vivid. A photo in one tone keeps that tone.
  function findLevels(photo) {
    const points = samplePoints(photo);
    if (!points.length) return null;
    const limits = [0, 1, 2, 3].map((channel) => {
      const values = points.map((point) => point[channel]).sort((a, b) => a - b);
      const at = (share) => values[Math.floor((values.length - 1) * share)];
      return { low: at(0.007), high: at(0.993) };
    });
    const levelsFor = (share) => [0, 1, 2].map((channel) => {
      const mix = (end) => limits[3][end] + (limits[channel][end] - limits[3][end]) * share;
      return { low: mix("low"), gain: Math.max(1, 245 / Math.max(60, mix("high") - mix("low"))) };
    });
    if (isOneTone(points)) return levelsFor(0);
    const vividness = (levels) => points.reduce((sum, point) => {
      const colors = levels.map(({ low, gain }, channel) => clamp((point[channel] - low) * gain, 0, 255));
      return sum + Math.max(...colors) - Math.min(...colors);
    }, 0);
    const least = 1.05 * vividness([0, 1, 2].map(() => ({ low: 0, gain: 1 })));
    return [1, 0.5].map(levelsFor).find((levels) => vividness(levels) >= least) ?? levelsFor(0);
  }

  // Whether the photo has colors of its own, which the model must not replace.
  function findOwnColor(photo, item) {
    const state = stateOf(item);
    if (state.hasColor === null) {
      state.hasColor = !isOneTone(samplePoints(photo));
      if (state.hasColor) queueMicrotask(() => onChange(item));
    }
    return state.hasColor;
  }

  // The photo with its light brought back and in color. Null when neither is chosen. `photo` may be a copy already.
  function toned(photo, { item, repair }) {
    const colors = item && repair.colors && repair.amount ? states.get(item)?.colors : null;
    if (!item || (!repair.fade && !colors)) return null;
    const key = [photo, repair.fade, colors?.canvas, colors && repair.amount];
    if (tonedCopy?.key.every((part, i) => part === key[i])) return tonedCopy.picture;
    const levels = repair.fade ? tonedCopy?.key[0] === photo && tonedCopy.levels || findLevels(photo) : null;
    releaseToned();
    const { naturalWidth: width, naturalHeight: height } = photo;
    const picture = createPhotoCopy(width, height);
    const drawing = picture.getContext("2d");
    drawing.drawImage(photo, 0, 0);
    if (levels) {
      // Take the darkest value away, then multiply, for each color.
      const fillWith = (operation, values) => {
        drawing.globalCompositeOperation = operation;
        drawing.fillStyle = `rgb(${values.map(Math.round).join()})`;
        drawing.fillRect(0, 0, width, height);
      };
      fillWith("difference", levels.map(({ low }) => low));
      fillWith("color-dodge", levels.map(({ gain }) => 255 * (1 - 1 / gain)));
    }
    if (colors) {
      drawing.globalCompositeOperation = "color";
      drawing.globalAlpha = repair.amount / 100;
      drawing.drawImage(colors.canvas, 0, 0, width, height);
      drawing.globalAlpha = 1;
    }
    drawing.globalCompositeOperation = "destination-in";
    drawing.drawImage(photo, 0, 0);
    tonedCopy = { key, levels, picture };
    return picture;
  }

  // Phones have little memory for large canvases, and free it late without this.
  function releaseToned() {
    if (tonedCopy) tonedCopy.picture.width = 0;
    tonedCopy = null;
  }

  function release() {
    releaseToned();
    repairedCopy = null;
  }

  // Start again after a failure, and stop what is no longer wanted.
  function choose(item, repair) {
    stateOf(item).failure = null;
    dropAll((job) => job.item === item && (job.kind === "scratches" && !repair.scratches || job.kind === "colors" && !repair.colors));
  }

  // Use other marks for the scratches. Null looks for them again.
  function changeMarks(item, marks) {
    dropAll((job) => job.item === item && job.kind !== "erase");
    Object.assign(stateOf(item), { marks, scratches: null, failure: null });
  }

  // `onDone` gets the patch for the marked place, and for its shadow if wanted, unless it fails.
  function erase(item, marks, withShadow, adjustments, onDone) {
    dropAll((job) => job.item === item && job.kind === "colors");
    stateOf(item).failure = null;
    add({ item, kind: "erase", marks, withShadow, patches: patchesFor(item, adjustments), onDone });
  }

  function isBusy(item) {
    return jobs.some((job) => job.item === item);
  }

  return {
    none, changes, repaired, toned, release, choose, changeMarks, erase, createMarks,
    marks: (item) => states.get(item)?.marks ?? null,
    failure: (item) => states.get(item)?.failure ?? null,
    // What is being worked out for a photo: "scratches", "erase" or "colors".
    step: (item) => jobs.find((job) => job.item === item)?.kind ?? null,
    isWorking: isBusy,
    hasColor: (item) => Boolean(states.get(item)?.hasColor),
    hasScratches: (item) => Boolean(states.get(item)?.scratches && !states.get(item).scratches.isEmpty),
    dropUnused: (isUsed) => dropAll(({ item }) => !isUsed(item)),
    onChange: (listener) => { onChange = listener; },
  };
})();

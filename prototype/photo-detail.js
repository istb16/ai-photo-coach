"use strict";

// Take the noise out of a photo, or bring out its detail, with a model that loads when it is first used.
// Each result is a copy of the whole photo, at the size that the chosen format needs, and is drawn in place of it.
const photoDetail = (() => {
  // Cleaning never adds pixels. The finer version has up to twice as many on each side.
  const largestScale = { clean: 1, finer: 2 };
  // Copies this large do not fit into the memory of a phone together.
  const largeCopy = 4e6;
  const results = new WeakMap();
  const failures = new WeakMap();
  const jobs = [];
  let large = null;
  let onChange = () => {};

  function sizedCanvas(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    // The drawing code reads the size of an image from these.
    canvas.naturalWidth = width;
    canvas.naturalHeight = height;
    return canvas;
  }

  function shrunk(canvas, share) {
    const smaller = sizedCanvas(Math.round(canvas.width * share), Math.round(canvas.height * share));
    const drawing = smaller.getContext("2d");
    drawing.imageSmoothingQuality = "high";
    drawing.drawImage(canvas, 0, 0, smaller.width, smaller.height);
    return smaller;
  }

  function askWorker(job, message) {
    return new Promise((resolve, reject) => {
      job.worker = new Worker("detail-worker.js", { type: "module" });
      job.worker.addEventListener("message", ({ data }) => {
        if (data.type === "progress") {
          job.share = data.share;
          job.onProgress();
        } else if (data.type === "done") resolve(data.buffer);
        else reject(new Error(data.type));
      });
      job.worker.addEventListener("error", () => reject(new Error("failed")));
      job.stop = () => reject(new Error("stopped"));
      job.worker.postMessage(message, [message.buffer]);
    });
  }

  async function improve(job) {
    const { item, kind, scale } = job;
    const resource = openImage(item);
    try {
      const { image } = resource;
      await image.decode();
      if (!jobs.includes(job)) return null;
      const reduced = Math.min(1, scale);
      const finer = scale > 1 ? 2 : 1;
      const width = Math.max(1, Math.round(image.naturalWidth * reduced));
      const height = Math.max(1, Math.round(image.naturalHeight * reduced));
      const canvas = sizedCanvas(width, height);
      const drawing = canvas.getContext("2d", { colorSpace: "srgb", willReadFrequently: true });
      drawing.imageSmoothingQuality = "high";
      drawing.drawImage(image, 0, 0, width, height);
      const { buffer } = drawing.getImageData(0, 0, width, height).data;
      const improved = await askWorker(job, { kind, buffer, width, height, finer });
      const result = sizedCanvas(width * finer, height * finer);
      result.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(improved), result.width, result.height), 0, 0);
      return { canvas: scale < reduced * finer ? shrunk(result, scale / finer) : result, scale, blended: null };
    } finally {
      job.worker?.terminate();
      releaseImage(resource);
    }
  }

  function keep({ item, kind }, result) {
    if (result.canvas.width * result.canvas.height > largeCopy) {
      if (large) results.get(large.item)?.delete(large.kind);
      large = { item, kind };
    }
    if (!results.has(item)) results.set(item, new Map());
    results.get(item).set(kind, result);
  }

  async function run() {
    const [job] = jobs;
    let result = null;
    let failure = null;
    try {
      result = await improve(job);
    } catch (error) {
      failure = error.message === "unsupported" ? "unsupported" : "failed";
    }
    // A job that was dropped has already made room for the next one.
    if (jobs[0] !== job) return;
    jobs.shift();
    if (result) keep(job, result);
    else failures.set(job.item, failure);
    if (jobs.length) run();
    onChange(job.item);
    job.settle();
  }

  function drop(job) {
    const running = jobs[0] === job;
    jobs.splice(jobs.indexOf(job), 1);
    job.stop?.();
    job.settle();
    if (running && jobs.length) run();
  }

  function request(item, kind, scale) {
    if (failures.has(item)) return;
    const queued = jobs.find((job) => job.item === item && job.kind === kind);
    if (queued && queued.scale >= scale * 0.98) return;
    if (queued) drop(queued);
    const job = { item, kind, scale, share: 0, onProgress: () => onChange(item, true) };
    job.settled = new Promise((resolve) => { job.settle = resolve; });
    jobs.push(job);
    if (jobs.length === 1) run();
  }

  // The photo with `amount` percent of the change. Null until there is one. `scale` is how large the photo is drawn.
  function picture(photo, { kind, amount, item }, scale) {
    if (kind === "none" || !amount) return null;
    const needed = Math.min(scale, largestScale[kind]);
    const result = results.get(item)?.get(kind);
    if (!result || result.scale < needed * 0.98) request(item, kind, needed);
    if (!result || amount === 100) return result?.canvas ?? null;
    if (result.blended?.amount !== amount) {
      const { width, height } = result.canvas;
      const canvas = sizedCanvas(width, height);
      const drawing = canvas.getContext("2d");
      drawing.imageSmoothingQuality = "high";
      drawing.drawImage(photo, 0, 0, width, height);
      drawing.globalCompositeOperation = "source-atop";
      drawing.globalAlpha = amount / 100;
      drawing.drawImage(result.canvas, 0, 0);
      result.blended = { amount, canvas };
    }
    return result.blended.canvas;
  }

  // Stop what was asked for this photo and is no longer chosen, and try again after a failure.
  function choose(item, kind) {
    failures.delete(item);
    for (const job of jobs.filter((other) => other.item === item && other.kind !== kind)) drop(job);
  }

  const jobFor = (item) => jobs.find((job) => job.item === item);

  return {
    picture, choose,
    isWorking: (item) => Boolean(jobFor(item)),
    share: (item) => jobFor(item)?.share ?? 0,
    failure: (item) => failures.get(item) ?? null,
    settled: (item) => jobFor(item)?.settled,
    onChange: (listener) => { onChange = listener; },
  };
})();

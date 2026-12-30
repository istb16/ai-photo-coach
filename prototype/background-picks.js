"use strict";

// The people and things that were tapped to stay sharp, or to blur with the rest, for each photo.
// `automatic` gives the outline that was found without a tap, undefined while that is still being looked for.
function createBackgroundPicks({ automatic, onChange }) {
  const outlines = new WeakMap();
  const problems = new WeakMap();
  const waiting = [];
  // The model stays ready between two taps, and leaves the memory soon after the last one.
  const idleTime = 20000;
  let open = null;
  let idleTimer;
  let running = false;

  function close() {
    clearTimeout(idleTimer);
    if (!open) return;
    open.detector.close();
    releaseImage(open.resource);
    open = null;
  }

  async function openFor(source) {
    clearTimeout(idleTimer);
    if (open?.source === source) return open;
    close();
    const opened = { source, resource: openImage(source), detector: createPhotoDetector() };
    open = opened;
    await opened.resource.image.decode();
    await opened.detector.start({ only: "tap" });
    return opened;
  }

  // Undefined without a tap, and null when nothing is left to stay sharp.
  function outline(source) {
    return outlines.get(source);
  }

  function current(source) {
    return outlines.has(source) ? outlines.get(source) : automatic(source) ?? null;
  }

  function isKept(source, { x, y }) {
    const kept = current(source);
    if (!kept) return false;
    const { width, height } = kept;
    return kept.getContext("2d").getImageData(Math.min(width - 1, Math.floor(x * width)), Math.min(height - 1, Math.floor(y * height)), 1, 1).data[3] > 127;
  }

  async function pick(tapped) {
    const { source, point, isAdded } = tapped;
    const { resource, detector } = await openFor(source);
    const picked = await backgroundOutline.findAt(resource.image, point, detector);
    if (!waiting.includes(tapped)) return;
    if (!picked) {
      problems.set(source, "nothing");
      return;
    }
    const kept = current(source);
    if (isAdded) outlines.set(source, kept ? backgroundOutline.add(kept, picked) : picked);
    else if (kept) outlines.set(source, backgroundOutline.remove(kept, picked));
  }

  async function run() {
    if (running) return;
    running = true;
    while (waiting.length && automatic(waiting[0].source) !== undefined) {
      const [tap] = waiting;
      try {
        await pick(tap);
      } catch {
        problems.set(tap.source, "failed");
        close();
      }
      // A reset meanwhile has already taken this one away.
      if (waiting[0] === tap) waiting.shift();
      onChange(tap.source);
    }
    running = false;
    if (open) idleTimer = setTimeout(close, idleTime);
  }

  // Whatever is sharp now gets blurred by a tap, and the other way round.
  function tap(source, point) {
    problems.delete(source);
    waiting.push({ source, point, isAdded: !isKept(source, point) });
    run();
  }

  // Go back to the outline that was found without a tap.
  function forget(source) {
    waiting.splice(0, waiting.length, ...waiting.filter((item) => item.source !== source));
    outlines.delete(source);
    problems.delete(source);
  }

  return {
    tap, run, forget, outline,
    // Let go of the model when its tool closes.
    rest: () => { if (!running) close(); },
    isWorking: (source) => waiting.some((item) => item.source === source),
    points: (source) => waiting.filter((item) => item.source === source).map(({ point }) => point),
    problem: (source) => problems.get(source),
  };
}

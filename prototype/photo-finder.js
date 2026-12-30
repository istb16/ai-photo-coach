"use strict";

// Look for something in photos with the detector, one photo at a time, and remember it for each photo.
// `find` gets the image and a detector of its own. Nothing loads before the first photo is asked for.
function createPhotoFinder(find) {
  const results = new WeakMap();
  const failed = new WeakSet();
  const waiting = [];
  let onChange = () => {};

  async function lookIn(source) {
    const resource = openImage(source);
    let detector = null;
    try {
      await resource.image.decode();
      detector = createPhotoDetector();
      return await find(resource.image, detector);
    } finally {
      detector?.close();
      releaseImage(resource);
    }
  }

  async function run() {
    const [source] = waiting;
    try {
      results.set(source, await lookIn(source));
    } catch {
      // The next change of a control tries again.
      failed.add(source);
    }
    waiting.shift();
    onChange(source);
    if (waiting.length) run();
  }

  function look(source) {
    if (results.has(source) || waiting.includes(source)) return;
    failed.delete(source);
    waiting.push(source);
    if (waiting.length === 1) run();
  }

  // With automatic detection on, a look can start when its tool opens, before the first change needs it.
  function prepare(source) {
    if (cameraOptions.detection && !failed.has(source)) look(source);
  }

  return {
    look,
    prepare,
    // Undefined until the photo has been read.
    result: (source) => results.get(source),
    isLooking: (source) => waiting.includes(source),
    hasFailed: (source) => failed.has(source),
    onChange: (listener) => { onChange = listener; },
  };
}

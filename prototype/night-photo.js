"use strict";

// Take a short burst from the camera and merge it in a worker into one photo with less noise.
function createNightPhoto(video) {
  const frameCount = 8;
  let stopMerge = null;

  function close() {
    stopMerge?.();
  }

  // Wait for the next picture. The timeout covers a stalled camera and browsers without frame callbacks.
  function nextFrame() {
    return new Promise((resolve) => {
      const timeout = setTimeout(resolve, video.requestVideoFrameCallback ? 250 : 45);
      video.requestVideoFrameCallback?.(() => {
        clearTimeout(timeout);
        resolve();
      });
    });
  }

  // Resolve to the merged pixels, or to null when merging fails, takes too long or is stopped.
  function merge(message) {
    return new Promise((resolve) => {
      const worker = new Worker("night-worker.js");
      const finish = (pixels) => {
        clearTimeout(timeout);
        worker.terminate();
        stopMerge = null;
        resolve(pixels);
      };
      const timeout = setTimeout(() => finish(null), 20000);
      stopMerge = () => finish(null);
      worker.addEventListener("message", ({ data }) => finish(new Uint8ClampedArray(data)));
      worker.addEventListener("error", () => finish(null));
      worker.postMessage(message, message.buffers);
    });
  }

  // Draw the merged photo. If merging fails, the canvas keeps the last single frame.
  async function capture(drawing, crop, { isCurrent, onMerge }) {
    const { width, height } = drawing.canvas;
    const buffers = [];
    for (let index = 0; index < frameCount; index += 1) {
      if (index) await nextFrame();
      if (!isCurrent()) return;
      drawing.drawImage(video, ...crop, 0, 0, width, height);
      buffers.push(drawing.getImageData(0, 0, width, height).data.buffer);
    }
    onMerge();
    const pixels = await merge({ width, height, buffers });
    if (pixels) drawing.putImageData(new ImageData(pixels, width, height), 0, 0);
  }

  return { capture, close };
}

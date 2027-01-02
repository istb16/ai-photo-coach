"use strict";

// Put the finished picture in place of the photo, so that every tool can be used once more on top of it.
// Each stacked photo remembers the one below, which keeps what was chosen for it.
const photoLayers = (() => {
  const stack = document.querySelector("#stack-edits");
  const undo = document.querySelector("#undo-stack");
  const redo = document.querySelector("#redo-stack");
  // What was last stacked on a photo, and the choices that made it.
  const above = new WeakMap();
  let working = null;

  // The photo before anything was stacked on it.
  function first(source) {
    let lowest = source;
    while (lowest?.base) lowest = lowest.base;
    return lowest;
  }

  function stop() {
    working = null;
    photoAdjustments.tellNews();
  }

  // The stacked photo to go forward to, as long as nothing was changed since.
  function following(item, choices) {
    const next = above.get(item);
    return next?.choices === choices ? next.source : null;
  }

  function refresh(item, choices) {
    if (working && (working.source !== item || working.choices !== choices)) stop();
    // While a photo is loading the buttons stay where they are.
    const shown = item ?? activeSource();
    const canRedo = Boolean(shown && following(shown, photoAdjustments.chosen(shown)));
    undo.hidden = !shown?.base;
    redo.hidden = !canRedo;
    stack.hidden = canRedo;
    undo.disabled = redo.disabled = !item || Boolean(working);
    stack.disabled = !item || Boolean(working) || !photoAdjustments.isChanged(item) || photoAdjustments.isWorking(item);
  }

  function failures(source) {
    return [photoDetail.failure(source), photoRepair.failure(source)].join();
  }

  // The whole photo with everything that was chosen, at its own size. Null when it is no longer wanted.
  async function finish(job) {
    const { source, choices: { detail } } = job;
    const resource = openImage(source);
    const target = createCanvas(1, 1);
    const known = failures(source);
    // A small photo that was made finer keeps the pixels that the format shows.
    const scale = detail.kind === "finer" && detail.amount ? clamp(photoDrawing.place(canvas).scale, 1, 2) : 1;
    try {
      const { image } = resource;
      await image.decode();
      if (working !== job) return null;
      const size = originalDimensions(image.naturalWidth * scale, image.naturalHeight * scale);
      const draw = () => drawOutput(target.getContext("2d"), target, image, size, defaultFraming("cover"), photoAdjustments.get(source));
      draw();
      while (photoAdjustments.isWorking(source)) {
        await photoAdjustments.nextNews();
        if (working !== job) return null;
        draw();
      }
      if (failures(source) !== known) throw new Error("failed");
      const blob = await encodeJPEG(target, 0.97);
      return working === job ? blob : null;
    } finally {
      target.width = target.height = 0;
      releaseImage(resource);
    }
  }

  async function show(from, to, message, next) {
    replaceSource(from, to);
    await loadActive(message, { keepsPicture: true });
    next.focus({ preventScroll: true });
  }

  stack.addEventListener("click", async () => {
    const source = activeSource();
    const choices = photoAdjustments.chosen(source);
    const job = { source, choices };
    working = job;
    refresh(source, choices);
    showStatus(choices.detail.kind === "none" ? t("今の仕上がりに重ねています。")
      : t("今の仕上がりに重ねています。大きな写真では、1分ほどかかることがあります。"));
    try {
      const file = await finish(job);
      if (!file) return;
      working = null;
      const stacked = { file, base: source, take: source.take };
      above.set(source, { source: stacked, choices });
      // Going back one step is quick. Further back, the large copies are made again.
      if (source.base) photoDetail.forget(source.base);
      const { take } = source;
      if (take) {
        const { tilt = null, exposureChanged } = take.context;
        photoCheck.check(stacked, {
          ...take.context, handover: null, tilt: tilt === null ? null : tilt + choices.angle,
          exposureChanged: exposureChanged || choices.brightness !== 0 || choices.look !== "none",
        });
      }
      await show(source, stacked, t("今の仕上がりに重ねました。続けて加工できます。"), undo);
    } catch {
      if (working !== job) return;
      working = null;
      photoAdjustments.show();
      showStatus(t("重ねられませんでした。通信を確かめて、もう一度「重ねる」を押してください。"), true);
    }
  });
  undo.addEventListener("click", () => {
    const source = activeSource();
    show(source, source.base, t("重ねる前に戻しました。"), redo);
  });
  redo.addEventListener("click", () => {
    const source = activeSource();
    show(source, following(source, photoAdjustments.chosen(source)), t("もう一度重ねました。"), undo);
  });

  return { first, refresh };
})();

"use strict";

// What was chosen for each photo, and the controls for its brightness and level.
const photoAdjustments = (() => {
  const panel = document.querySelector("#tool-brightness");
  const brightness = document.querySelector("#brightness");
  const straighten = document.querySelector("#straighten");
  const brightnessValue = document.querySelector("#brightness-value");
  const straightenValue = document.querySelector("#straighten-value");
  const observation = document.querySelector("#brightness-observation");
  const notice = document.querySelector("#straighten-notice");
  const resetBrightness = document.querySelector("#reset-brightness");
  const resetLevel = document.querySelector("#reset-level");
  const pickLine = document.querySelector("#pick-level-line");
  const picker = document.querySelector("#level-line-picker");
  const preview = document.querySelector("#level-line-preview");
  const instructions = document.querySelector("#level-line-help");
  const drawing = preview.getContext("2d");
  const edits = new WeakMap();
  const listeners = [];
  const none = {
    brightness: 0, angle: 0, look: "none", amount: 100, face: faceRetouch.none, background: 0, detail: { kind: "none", amount: 100 },
    ...photoRepair.none,
  };
  const initialHelp = instructions.textContent;
  let source = null;
  let image = null;
  let firstPoint = null;
  let lastRange;

  function chosen(item) {
    return edits.get(item) ?? none;
  }

  function isChanged(item) {
    const { brightness: level, angle, look, face, background, detail } = chosen(item);
    return Boolean(photoRepair.changes(chosen(item)) || level || angle || look !== "none" || faceRetouch.changes(face) || background || detail.kind !== "none");
  }

  // What the detector found so far goes with the choices, since the look depends on it.
  function get(item) {
    const choices = chosen(item);
    return {
      ...choices, content: choices.look === "none" ? null : photoCheck.content(item),
      faces: faceRetouch.changes(choices.face) ? faceFinder.result(item) : null,
      outline: choices.background ? backgroundTools.outline(item) : null,
      detail: { ...choices.detail, item }, item,
    };
  }

  function describeBrightness(range) {
    const { naturalWidth: w, naturalHeight: h } = image;
    const { left, top, right, bottom } = range ?? { left: 0, top: 0, right: 1, bottom: 1 };
    const pixels = samplePixels(image, 48, [left * w, top * h, (right - left) * w, (bottom - top) * h]);
    let total = 0;
    let opacity = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      total += pixels[i + 3] * luminance(pixels[i], pixels[i + 1], pixels[i + 2]);
      opacity += pixels[i + 3];
    }
    if (!opacity) return "";
    const mean = Math.round(total / opacity);
    return range ? t("元の写真の指定範囲の平均明るさ {mean} / 255", { mean }) : t("元の写真の全体の平均明るさ {mean} / 255", { mean });
  }

  function refreshObservation() {
    if (!image || panel.hidden) return;
    const range = framingArea.selectedRange();
    if (range === lastRange) return;
    lastRange = range;
    try {
      observation.textContent = describeBrightness(range);
    } catch {
      observation.textContent = "";
    }
  }

  function setPicker(open) {
    picker.hidden = !open;
    pickLine.setAttribute("aria-expanded", String(open));
    firstPoint = null;
    instructions.textContent = initialHelp;
    if (open) {
      drawSourcePreview(drawing, image, 1);
    } else {
      preview.width = 0;
      preview.height = 0;
    }
  }

  function refresh(item, original) {
    const shown = original ? item : null;
    const choices = chosen(item);
    lookTools.refresh(shown, choices);
    faceTools.refresh(shown, choices.face);
    backgroundTools.refresh(shown, choices.background);
    detailTools.refresh(shown, choices.detail);
    repairTools.refresh(shown, choices.repair);
    eraserTools.refresh(shown, choices.erased);
    photoLayers.refresh(shown, choices);
    photoDrawing.release(original ? choices : undefined);
    if (item !== source) {
      setPicker(false);
      observation.textContent = "";
      lastRange = null;
    }
    source = item;
    image = original;
    previewFrame.style.setProperty("--picture-ratio", String(canvas.width / canvas.height));
    previewFrame.toggleAttribute("data-working", Boolean(shown)
      && (faceFinder.isLooking(shown) || backgroundTools.isLooking(shown) || photoDetail.isWorking(shown) || photoRepair.isWorking(shown)));
    brightness.disabled = straighten.disabled = !image;
    pickLine.disabled = !image || !drawing;
    if (!image) {
      resetBrightness.disabled = resetLevel.disabled = true;
      return;
    }
    const { brightness: level, angle } = choices;
    brightness.value = String(level);
    brightnessValue.value = String(level);
    straighten.value = String(angle);
    straightenValue.value = `${angle}°`;
    notice.hidden = !angle;
    resetBrightness.disabled = !level;
    resetLevel.disabled = !angle;
    refreshObservation();
  }

  // Whether something chosen for this photo is still being worked out, so that it cannot show yet.
  function isWorking(item) {
    const { look, face, background } = chosen(item);
    return photoDetail.isWorking(item) || photoRepair.isWorking(item) || (faceRetouch.changes(face) && faceFinder.isLooking(item))
      || (background > 0 && backgroundTools.isLooking(item)) || (look !== "none" && photoCheck.state(item) === "waiting");
  }

  function tellNews() {
    for (const resolve of listeners.splice(0)) resolve();
  }

  // Resolves at the next news about any photo.
  function nextNews() {
    return new Promise((resolve) => { listeners.push(resolve); });
  }

  // Draw a photo again when more is known about it. One that is not shown now only needs its carousel prepared again.
  // While the carousel is being prepared, it waits for its photos itself.
  function redraw(item) {
    tellNews();
    if (exporting) return;
    if (item === source && image) changePhotoAdjustments();
    else if (entries.some((entry) => entry.source === item)) invalidateCarousel();
  }

  // Something was found for one tool. The photo only changes when that tool is in use.
  function update(item, tool) {
    const isUsed = tool === "face" ? faceRetouch.changes(chosen(item).face) : chosen(item).background;
    if (isUsed) {
      redraw(item);
      return;
    }
    tellNews();
    if (item === source && image) refresh(item, image);
  }

  // Show the controls again when something about the photo changed that is not part of the picture.
  function show() {
    if (source && image) refresh(source, image);
  }

  // Keep something that was worked out for a photo, which may no longer be the one that is shown.
  function change(item, next) {
    edits.set(item, { ...chosen(item), ...next(chosen(item)) });
  }

  // Take new values from the controls or from a suggestion. The controls then show them, and the person can change them.
  function suggest(change, isMoving = false) {
    if (!source || !image) return;
    edits.set(source, { ...chosen(source), ...change });
    changePhotoAdjustments(isMoving);
  }

  function readSliders(isMoving = false) {
    suggest({ brightness: brightness.valueAsNumber, angle: straighten.valueAsNumber }, isMoving);
  }

  pickLine.addEventListener("click", () => {
    if (image && drawing) setPicker(picker.hidden);
  });
  preview.addEventListener("click", (event) => {
    const point = pointWithin(preview, event);
    if (!firstPoint) {
      firstPoint = point;
      drawPickedPoint(drawing, point.x * preview.width, point.y * preview.height);
      instructions.textContent = t("線のもう一方の端を選んでください。");
      return;
    }
    const dx = (point.x - firstPoint.x) * image.naturalWidth;
    const dy = (point.y - firstPoint.y) * image.naturalHeight;
    const angle = Math.round(-Math.atan(dy / dx) * 1800 / Math.PI) / 10;
    if (Math.abs(point.x - firstPoint.x) < 0.04 || Math.abs(angle) > 15) {
      setPicker(true);
      instructions.textContent = t("横に離れた二点を選んでください。補正できる角度は±15°です。");
      return;
    }
    straighten.value = String(angle);
    setPicker(false);
    pickLine.focus();
    readSliders();
  });
  for (const slider of [brightness, straighten]) slider.addEventListener("input", () => readSliders(true));
  resetBrightness.addEventListener("click", () => {
    brightness.value = "0";
    brightness.focus();
    readSliders();
  });
  resetLevel.addEventListener("click", () => {
    straighten.value = "0";
    setPicker(false);
    straighten.focus();
    readSliders();
  });

  return { none, chosen, get, isChanged, isWorking, nextNews, tellNews, suggest, change, show, redraw, update, refresh, refreshObservation };
})();

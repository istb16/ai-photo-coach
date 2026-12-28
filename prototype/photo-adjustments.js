"use strict";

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
  const defaults = { brightness: 0, angle: 0 };
  const initialHelp = instructions.textContent;
  let source = null;
  let image = null;
  let firstPoint = null;
  let lastRange;

  function get(item) {
    return edits.get(item) ?? defaults;
  }

  function draw(context, photo, crop, destination, { angle, brightness }) {
    if (!angle) {
      context.drawImage(photo, ...crop, ...destination);
    } else {
      const width = photo.naturalWidth;
      const height = photo.naturalHeight;
      const radians = angle * Math.PI / 180;
      const [x, y, cropWidth, cropHeight] = crop;
      const [left, top, drawWidth, drawHeight] = destination;
      // Inscribe a centered rectangle with the original aspect ratio in the rotated image.
      const inset = 1 / (Math.cos(radians) + Math.abs(Math.sin(radians)) * Math.max(width / height, height / width));
      context.save();
      context.beginPath();
      context.rect(left, top, drawWidth, drawHeight);
      context.clip();
      context.translate(left + drawWidth / 2, top + drawHeight / 2);
      context.scale(drawWidth / (cropWidth * inset), drawHeight / (cropHeight * inset));
      context.translate((width / 2 - x - cropWidth / 2) * inset, (height / 2 - y - cropHeight / 2) * inset);
      context.rotate(radians);
      context.drawImage(photo, -width / 2, -height / 2);
      context.restore();
    }
    if (!brightness) return;
    // Tint the photo pixels only, keeping transparent areas, padding and captions intact.
    context.save();
    context.globalCompositeOperation = "source-atop";
    context.globalAlpha = Math.abs(brightness) / 100;
    context.fillStyle = brightness > 0 ? "#fff" : "#000";
    context.fillRect(...destination);
    context.restore();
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
    if (item !== source) {
      setPicker(false);
      observation.textContent = "";
      lastRange = null;
    }
    source = item;
    image = original;
    brightness.disabled = straighten.disabled = !image;
    pickLine.disabled = !image || !drawing;
    if (!image) {
      resetBrightness.disabled = resetLevel.disabled = true;
      return;
    }
    const { brightness: amount, angle } = get(source);
    brightness.value = String(amount);
    brightnessValue.value = String(amount);
    straighten.value = String(angle);
    straightenValue.value = `${angle}°`;
    notice.hidden = !angle;
    resetBrightness.disabled = !amount;
    resetLevel.disabled = !angle;
    refreshObservation();
  }

  function change() {
    if (!source || !image) return;
    edits.set(source, { brightness: brightness.valueAsNumber, angle: straighten.valueAsNumber });
    changePhotoAdjustments();
  }

  // Put a suggested value in the controls, where the person sees the result and can change it.
  function suggest(change) {
    if (!source || !image) return;
    edits.set(source, { ...get(source), ...change });
    changePhotoAdjustments();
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
    change();
  });
  brightness.addEventListener("input", change);
  straighten.addEventListener("input", change);
  resetBrightness.addEventListener("click", () => {
    brightness.value = "0";
    brightness.focus();
    change();
  });
  resetLevel.addEventListener("click", () => {
    straighten.value = "0";
    setPicker(false);
    straighten.focus();
    change();
  });

  return { get, suggest, draw, refresh, refreshObservation };
})();

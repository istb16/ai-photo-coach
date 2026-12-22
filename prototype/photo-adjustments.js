"use strict";

const photoAdjustments = (() => {
  const panel = document.querySelector("#photo-adjustments");
  const brightness = document.querySelector("#brightness");
  const straighten = document.querySelector("#straighten");
  const brightnessValue = document.querySelector("#brightness-value");
  const straightenValue = document.querySelector("#straighten-value");
  const observation = document.querySelector("#brightness-observation");
  const notice = document.querySelector("#straighten-notice");
  const reset = document.querySelector("#reset-adjustments");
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
    const sample = document.createElement("canvas");
    sample.width = 48;
    sample.height = 48;
    const ctx = sample.getContext("2d", { colorSpace: "srgb", willReadFrequently: true });
    if (!ctx) return "";
    const { naturalWidth: w, naturalHeight: h } = image;
    const { left, top, right, bottom } = range ?? { left: 0, top: 0, right: 1, bottom: 1 };
    ctx.drawImage(image, left * w, top * h, (right - left) * w, (bottom - top) * h, 0, 0, 48, 48);
    const pixels = ctx.getImageData(0, 0, 48, 48).data;
    let total = 0;
    let opacity = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      total += pixels[i + 3] * (pixels[i] * 0.2126 + pixels[i + 1] * 0.7152 + pixels[i + 2] * 0.0722);
      opacity += pixels[i + 3];
    }
    const area = range ? "指定範囲" : "全体";
    return opacity ? `元の写真の${area}の平均明るさ ${Math.round(total / opacity)} / 255` : "";
  }

  function refreshObservation() {
    if (!image || !panel.open) return;
    const range = photoCoach.selectedRange();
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
      const width = image.naturalWidth;
      const height = image.naturalHeight;
      const scale = Math.min(416 / width, 280 / height, 1);
      preview.width = Math.max(1, Math.round(width * scale));
      preview.height = Math.max(1, Math.round(height * scale));
      drawing.drawImage(image, 0, 0, preview.width, preview.height);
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
    panel.hidden = !image;
    if (!image) return;
    const { brightness: amount, angle } = get(source);
    brightness.value = String(amount);
    brightnessValue.value = String(amount);
    straighten.value = String(angle);
    straightenValue.value = `${angle}°`;
    notice.hidden = !angle;
    reset.disabled = !angle && !amount;
    pickLine.disabled = !drawing;
    refreshObservation();
  }

  function change() {
    if (!source || !image) return;
    edits.set(source, { brightness: brightness.valueAsNumber, angle: straighten.valueAsNumber });
    changePhotoAdjustments();
  }

  panel.addEventListener("toggle", refreshObservation);
  pickLine.addEventListener("click", () => {
    if (image && drawing) setPicker(picker.hidden);
  });
  preview.addEventListener("click", ({ clientX, clientY }) => {
    const rect = preview.getBoundingClientRect();
    const point = { x: (clientX - rect.left) / rect.width, y: (clientY - rect.top) / rect.height };
    if (!firstPoint) {
      firstPoint = point;
      drawing.fillStyle = "#c4ffad";
      drawing.strokeStyle = "#24322d";
      drawing.beginPath();
      drawing.arc(point.x * preview.width, point.y * preview.height, 4, 0, 2 * Math.PI);
      drawing.fill();
      drawing.stroke();
      instructions.textContent = "線のもう一方の端を選んでください。";
      return;
    }
    const dx = (point.x - firstPoint.x) * image.naturalWidth;
    const dy = (point.y - firstPoint.y) * image.naturalHeight;
    const angle = Math.round(-Math.atan(dy / dx) * 1800 / Math.PI) / 10;
    if (Math.abs(point.x - firstPoint.x) < 0.04 || Math.abs(angle) > 15) {
      setPicker(true);
      instructions.textContent = "横に離れた二点を選んでください。補正できる角度は±15°です。";
      return;
    }
    straighten.value = String(angle);
    setPicker(false);
    pickLine.focus();
    change();
  });
  brightness.addEventListener("input", change);
  straighten.addEventListener("input", change);
  reset.addEventListener("click", () => {
    brightness.value = "0";
    straighten.value = "0";
    setPicker(false);
    brightness.focus();
    change();
  });

  return { get, draw, refresh, refreshObservation };
})();

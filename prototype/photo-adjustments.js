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
  const looks = document.querySelector("#looks");
  const lookStatus = document.querySelector("#look-status");
  const lookStrength = document.querySelector("#look-strength");
  const lookAmount = document.querySelector("#look-amount");
  const lookValue = document.querySelector("#look-value");
  const defaults = { brightness: 0, angle: 0, look: "none", amount: 100, face: faceRetouch.none, background: 0, detail: { kind: "none", amount: 100 } };
  const finished = {
    person: t("人物に合わせて整えました。"), animal: t("動物に合わせて整えました。"), plant: t("植物に合わせて整えました。"),
    food: t("料理に合わせて整えました。"), dish: t("料理に合わせて整えました。"), drink: t("飲み物に合わせて整えました。"),
  };
  const lookHelp = t(lookStatus.textContent);
  const initialHelp = instructions.textContent;
  let source = null;
  let image = null;
  let firstPoint = null;
  let lastRange;
  let scaled = null;

  function chosen(item) {
    return edits.get(item) ?? defaults;
  }

  // What the detector found so far goes with the choices, since the look depends on it.
  function get(item) {
    const choices = chosen(item);
    return {
      ...choices, content: choices.look === "none" ? null : photoCheck.content(item),
      faces: faceRetouch.changes(choices.face) ? faceFinder.faces(item) : null,
      outline: choices.background ? backgroundTools.outline(item) : null,
      detail: { ...choices.detail, item },
    };
  }

  // Draw onto the destination in pixels of the photo, turned around the middle of it.
  function drawTurned(context, photo, [x, y, cropWidth, cropHeight], [left, top, drawWidth, drawHeight], angle, paint) {
    const width = photo.naturalWidth;
    const height = photo.naturalHeight;
    const radians = angle * Math.PI / 180;
    // Inscribe a centered rectangle with the original aspect ratio in the rotated image.
    const inset = angle ? 1 / (Math.cos(radians) + Math.abs(Math.sin(radians)) * Math.max(width / height, height / width)) : 1;
    context.save();
    context.beginPath();
    context.rect(left, top, drawWidth, drawHeight);
    context.clip();
    context.translate(left + drawWidth / 2, top + drawHeight / 2);
    context.scale(drawWidth / (cropWidth * inset), drawHeight / (cropHeight * inset));
    context.translate((width / 2 - x - cropWidth / 2) * inset, (height / 2 - y - cropHeight / 2) * inset);
    context.rotate(radians);
    context.translate(-width / 2, -height / 2);
    paint();
    context.restore();
  }

  // The photo to draw. A copy with less noise or more detail has another size, so places on it move along.
  function withDetail(photo, crop, destination, { detail, faces }) {
    const copy = photoDetail.picture(photo, detail, destination[2] / crop[2]);
    if (!copy) return { photo, crop, faces };
    const across = copy.width / photo.naturalWidth;
    const down = copy.height / photo.naturalHeight;
    const [x, y, width, height] = crop;
    return {
      photo: copy, crop: [x * across, y * down, width * across, height * down],
      faces: faces && scaledFaces(faces, copy, across, down),
    };
  }

  // The face corrections keep their work for as long as the points stay the same object.
  function scaledFaces(faces, copy, across, down) {
    if (scaled?.faces !== faces || scaled.copy !== copy) {
      scaled = { faces, copy, points: faces.map((points) => points.map(({ x, y }) => ({ x: x * across, y: y * down }))) };
    }
    return scaled.points;
  }

  function draw(context, original, originalCrop, destination, adjustments) {
    const { angle, brightness, look = "none", amount, face, background, outline } = adjustments;
    const { photo, crop, faces } = withDetail(original, originalCrop, destination, adjustments);
    if (angle) drawTurned(context, photo, crop, destination, angle, () => context.drawImage(photo, 0, 0));
    else context.drawImage(photo, ...crop, ...destination);
    const patches = faceRetouch.patches(photo, faces, face, destination[2] / crop[2]);
    if (patches.length) {
      drawTurned(context, photo, crop, destination, angle, () => {
        for (const { canvas, area } of patches) context.drawImage(canvas, ...area);
      });
    }
    const frame = [crop, angle, patches.length ? face : null];
    if (background && outline) {
      backgroundBlur.draw(context, photo, destination, background, frame, (mask) => {
        drawTurned(mask, photo, crop, destination, angle, () => mask.drawImage(outline, 0, 0, photo.naturalWidth, photo.naturalHeight));
      });
      frame.push(background);
    }
    if (look !== "none" && amount) photoLook.draw(context, photo, destination, adjustments, frame);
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

  function refreshLookStatus(look) {
    const state = photoCheck.state(source);
    const message = state === "none" ? lookHelp : look === "none" ? ""
      : state === "waiting" ? t("写っているものを調べています。")
        : finished[photoCheck.content(source)?.kind] ?? t("写真に合わせて整えました。");
    if (lookStatus.textContent !== message) lookStatus.textContent = message;
    lookStatus.hidden = !message;
  }

  function refresh(item, original) {
    faceTools.refresh(original ? item : null, chosen(item).face);
    backgroundTools.refresh(original ? item : null, chosen(item).background);
    detailTools.refresh(original ? item : null, chosen(item).detail);
    if (!original) scaled = null;
    if (item !== source) {
      setPicker(false);
      observation.textContent = "";
      lastRange = null;
    }
    if (!original || chosen(item).look === "none") photoLook.release();
    if (!original || !faceRetouch.changes(chosen(item).face)) faceRetouch.release();
    if (!original || !chosen(item).background) backgroundBlur.release();
    source = item;
    image = original;
    brightness.disabled = straighten.disabled = looks.disabled = lookAmount.disabled = !image;
    pickLine.disabled = !image || !drawing;
    if (!image) {
      resetBrightness.disabled = resetLevel.disabled = true;
      return;
    }
    const { brightness: level, angle, look, amount } = chosen(source);
    looks.querySelector(`[value="${look}"]`).checked = true;
    lookStrength.hidden = look === "none";
    lookAmount.value = String(amount);
    lookValue.value = `${amount}%`;
    refreshLookStatus(look);
    brightness.value = String(level);
    brightnessValue.value = String(level);
    straighten.value = String(angle);
    straightenValue.value = `${angle}°`;
    notice.hidden = !angle;
    resetBrightness.disabled = !level;
    resetLevel.disabled = !angle;
    refreshObservation();
  }

  function change() {
    if (!source || !image) return;
    edits.set(source, {
      ...chosen(source), brightness: brightness.valueAsNumber, angle: straighten.valueAsNumber,
      look: looks.querySelector(":checked").value, amount: lookAmount.valueAsNumber,
    });
    changePhotoAdjustments();
  }

  // Draw a photo again when more is known about it. One that is not shown now only needs its carousel prepared again.
  function redraw(item) {
    if (item === source && image) changePhotoAdjustments();
    else if (entries.some((entry) => entry.source === item)) invalidateCarousel();
  }

  // Put a suggested value in the controls, where the person sees the result and can change it.
  function suggest(change) {
    if (!source || !image) return;
    edits.set(source, { ...chosen(source), ...change });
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
  looks.addEventListener("change", () => {
    if (!source || !image) return;
    // The first look at a photo finds out what is in it. The light and color of the whole photo do until then.
    if (chosen(source).look === "none") {
      photoCheck.check(source, { genre: "auto", findsSubjects: cameraOptions.detection, guided: false });
    }
    change();
  });
  lookAmount.addEventListener("input", change);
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

  return { get, suggest, redraw, draw, refresh, refreshObservation };
})();

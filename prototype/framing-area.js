"use strict";

// The part of the photo to keep: mark it, and suggest a framing that shows all of it.
const framingArea = (() => {
  const markArea = document.querySelector("#mark-area");
  const clearArea = document.querySelector("#clear-area");
  const picker = document.querySelector("#area-picker");
  const preview = document.querySelector("#area-preview");
  const drawing = preview.getContext("2d");
  const advice = document.querySelector("#framing-advice");
  const apply = document.querySelector("#apply-advice");
  const ranges = new WeakMap();

  let sourceInPicker = null;
  let firstCorner = null;
  let cursor = { x: 0.5, y: 0.5 };
  let recommended = null;

  function closePicker() {
    picker.hidden = true;
    firstCorner = null;
    markArea.textContent = t("残す範囲を指定");
    preview.width = 0;
    preview.height = 0;
  }

  function showRect(left, top, right, bottom, color, dash = []) {
    drawing.strokeStyle = color;
    drawing.lineWidth = 2;
    drawing.setLineDash(dash);
    drawing.strokeRect(left * preview.width, top * preview.height,
      (right - left) * preview.width, (bottom - top) * preview.height);
    drawing.setLineDash([]);
  }

  function drawPicker() {
    if (picker.hidden || !photo?.image.naturalWidth) return;
    const image = photo.image;
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    drawSourcePreview(drawing, image);

    const config = settings();
    if (config.fit === "cover") {
      const [x, y, w, h] = coverFrame(width, height, selectedOutputRatio(), config.position / 100);
      showRect(x / width, y / height, (x + w) / width, (y + h) / height, "#fff", [5, 4]);
    }

    const range = ranges.get(sourceInPicker);
    if (range) showRect(range.left, range.top, range.right, range.bottom, "#c4ffad");
    for (const point of [firstCorner, cursor]) {
      if (!point) continue;
      drawPickedPoint(
        drawing,
        clamp(point.x * preview.width, 4, preview.width - 4),
        clamp(point.y * preview.height, 4, preview.height - 4),
      );
    }
  }

  function updateAdvice(range) {
    recommended = null;
    advice.hidden = !range;
    apply.hidden = true;
    if (!range) return;

    const config = settings();
    const width = photo.image.naturalWidth;
    const height = photo.image.naturalHeight;
    const [x, y, cropWidth, cropHeight] = coverFrame(width, height, selectedOutputRatio(), config.position / 100);
    const tolerance = 0.5;
    const fitsCurrentFrame = range.left * width >= x - tolerance
      && range.right * width <= x + cropWidth + tolerance
      && range.top * height >= y - tolerance
      && range.bottom * height <= y + cropHeight + tolerance;

    if (config.fit === "contain" || fitsCurrentFrame) {
      advice.textContent = t("指定した範囲はこの投稿の枠に入っています。");
      return;
    }

    const positions = positionShowing(range, width, height, selectedOutputRatio());
    if (positions) {
      advice.textContent = t("今の枠では指定した範囲の一部が切れます。枠をずらすと、両端を残せます。");
      apply.textContent = t("収まる位置へ枠を移す");
      recommended = { fit: "cover", position: (positions[0] + positions[1]) * 50 };
    } else {
      advice.textContent = t("この比率で枠をいっぱいにすると、指定した範囲の一部が切れます。余白を足せます。撮り直すなら、残したいものが両方入るよう少し引いてみてください。");
      apply.textContent = t("余白を足して全体を残す");
      recommended = { fit: "contain", position: config.position };
    }
    apply.hidden = false;
  }

  function refresh() {
    const source = mode === "feed" || mode === "story" ? activeSource() : null;
    const hasImage = Boolean(source && photo?.image.naturalWidth);
    if (source !== sourceInPicker || !hasImage) {
      sourceInPicker = source;
      closePicker();
    }
    const straightened = hasImage && photoAdjustments.get(source).angle !== 0;
    markArea.disabled = !hasImage || !drawing || straightened;
    clearArea.hidden = !hasImage || !ranges.has(source);
    if (straightened && !picker.hidden) closePicker();
    updateAdvice(hasImage && !straightened ? ranges.get(source) : null);
    if (straightened) {
      advice.hidden = false;
      advice.textContent = t("水平補正中の見切れは仕上がりで確認できます。範囲指定を使うには水平補正を0°に戻してください。");
    }
    drawPicker();
    photoAdjustments.refreshObservation();
  }

  function selectCorner(point) {
    cursor = point;
    if (!firstCorner) {
      firstCorner = point;
      advice.textContent = t("反対側の角を選んでください。");
      apply.hidden = true;
      advice.hidden = false;
      drawPicker();
      return;
    }

    const left = Math.min(point.x, firstCorner.x);
    const right = Math.max(point.x, firstCorner.x);
    const top = Math.min(point.y, firstCorner.y);
    const bottom = Math.max(point.y, firstCorner.y);
    if (right - left < 0.015 || bottom - top < 0.015) {
      advice.textContent = t("最初の角から少し離れた場所を選んでください。");
      drawPicker();
      return;
    }

    ranges.set(sourceInPicker, { left, right, top, bottom });
    firstCorner = null;
    refresh();
  }

  markArea.addEventListener("click", () => {
    if (picker.hidden) {
      picker.hidden = false;
      markArea.textContent = t("元の写真を閉じる");
      drawPicker();
      preview.focus();
    } else {
      closePicker();
      refresh();
    }
  });
  clearArea.addEventListener("click", () => {
    ranges.delete(sourceInPicker);
    firstCorner = null;
    markArea.focus();
    refresh();
  });
  preview.addEventListener("click", (event) => {
    const { x, y } = pointWithin(preview, event);
    selectCorner({ x: clamp(x, 0, 1), y: clamp(y, 0, 1) });
  });
  preview.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      selectCorner(cursor);
      return;
    }

    const movement = arrowSteps[event.key];
    if (!movement) return;
    event.preventDefault();
    cursor = { x: clamp(cursor.x + movement.x, 0, 1), y: clamp(cursor.y + movement.y, 0, 1) };
    drawPicker();
  });
  apply.addEventListener("click", () => {
    if (!recommended) return;
    markArea.focus();
    changeFraming(recommended);
  });

  // The same part of another version of a photo. Straightening moves the places on it.
  function carry(from, to) {
    if (ranges.has(from) && !photoAdjustments.chosen(from).angle) ranges.set(to, ranges.get(from));
  }

  return { refresh, carry, selectedRange: () => ranges.get(sourceInPicker) };
})();

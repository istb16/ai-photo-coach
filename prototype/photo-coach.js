"use strict";

const photoCoach = (() => {
  const panel = document.querySelector("#photo-coach");
  const markArea = document.querySelector("#mark-area");
  const clearArea = document.querySelector("#clear-area");
  const picker = document.querySelector("#area-picker");
  const preview = document.querySelector("#area-preview");
  const drawing = preview.getContext("2d");
  const advice = document.querySelector("#framing-advice");
  const apply = document.querySelector("#apply-advice");
  const markBefore = document.querySelector("#mark-before");
  const clearBefore = document.querySelector("#clear-before");
  const guide = document.querySelector("#compare-guidance");
  const comparison = document.querySelector("#compare-photos");
  const before = document.querySelector("#compare-before");
  const after = document.querySelector("#compare-after");
  const afterFigure = document.querySelector("#after-figure");
  const ranges = new WeakMap();
  const references = new Map();

  let sourceInPicker = null;
  let firstCorner = null;
  let cursor = { x: 0.5, y: 0.5 };
  let recommended = null;
  let shownAfter = null;
  let afterUrl = null;

  const clamp = (value, low, high) => Math.max(low, Math.min(value, high));

  function closePicker() {
    picker.hidden = true;
    firstCorner = null;
    markArea.textContent = "残す範囲を指定";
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
    const scale = Math.min(416 / width, 280 / height);
    preview.width = Math.max(1, Math.round(width * scale));
    preview.height = Math.max(1, Math.round(height * scale));
    drawing.drawImage(image, 0, 0, preview.width, preview.height);

    const config = settings();
    if (config.fit === "cover") {
      const [x, y, w, h] = coverFrame(width, height, selectedOutputRatio(), config.position / 100);
      showRect(x / width, y / height, (x + w) / width, (y + h) / height, "#fff", [5, 4]);
    }

    const range = ranges.get(sourceInPicker);
    if (range) showRect(range.left, range.top, range.right, range.bottom, "#c4ffad");
    for (const point of [firstCorner, cursor]) {
      if (!point) continue;
      const x = clamp(point.x * preview.width, 4, preview.width - 4);
      const y = clamp(point.y * preview.height, 4, preview.height - 4);
      drawing.fillStyle = "#c4ffad";
      drawing.strokeStyle = "#24322d";
      drawing.beginPath();
      drawing.arc(x, y, 4, 0, Math.PI * 2);
      drawing.fill();
      drawing.stroke();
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
      advice.textContent = "指定した範囲はこの投稿枠に入っています。";
      return;
    }

    const horizontal = width - cropWidth > tolerance;
    const span = horizontal ? width : height;
    const cropSpan = horizontal ? cropWidth : cropHeight;
    const start = (horizontal ? range.left : range.top) * span;
    const end = (horizontal ? range.right : range.bottom) * span;
    const min = Math.max(0, end - cropSpan);
    const max = Math.min(start, span - cropSpan);
    if (min <= max && span > cropSpan) {
      advice.textContent = "今の枠では指定した範囲の一部が切れます。枠をずらすと、両端を残せます。";
      apply.textContent = "収まる位置へ枠を移す";
      recommended = { fit: "cover", position: (min + max) / 2 / (span - cropSpan) * 100 };
    } else {
      advice.textContent = "この比率で枠をいっぱいにすると、指定した範囲の一部が切れます。余白を足せます。撮り直すなら、残したいものが両方入るよう少し引いてみてください。";
      apply.textContent = "余白を足して全体を残す";
      recommended = { fit: "contain", position: config.position };
    }
    apply.hidden = false;
  }

  function updateAfter(file) {
    if (shownAfter === file) return;
    if (afterUrl) URL.revokeObjectURL(afterUrl);
    afterUrl = file ? URL.createObjectURL(file) : null;
    if (afterUrl) after.src = afterUrl;
    else after.removeAttribute("src");
    shownAfter = file;
  }

  function refresh() {
    const single = mode === "feed" || mode === "story";
    const source = single ? activeSource() : null;
    const hasImage = single && Boolean(photo?.image.naturalWidth);
    if (source !== sourceInPicker || !hasImage) {
      sourceInPicker = source;
      closePicker();
    }

    const reference = references.get(comparisonKey());
    const second = reference && reference.source !== source ? prepared : null;
    panel.hidden = !hasImage && !reference;
    markArea.disabled = !hasImage || !drawing;
    clearArea.hidden = !hasImage || !ranges.has(source);
    updateAdvice(hasImage ? ranges.get(source) : null);
    drawPicker();

    markBefore.disabled = !hasImage || !prepared;
    markBefore.textContent = reference ? "最初の一枚を入れ替える" : "最初の一枚にする";
    clearBefore.hidden = !reference;
    comparison.hidden = !reference;
    afterFigure.hidden = !second;
    if (reference) before.src = reference.url;
    else before.removeAttribute("src");
    updateAfter(second);
    guide.textContent = second
      ? "同じ投稿比率で、残したいものや写り方の違いを見比べられます。"
      : "最初の一枚を指定してから、次の写真を選ぶかカメラで撮ってください。";
  }

  function selectCorner(point) {
    cursor = point;
    if (!firstCorner) {
      firstCorner = point;
      advice.textContent = "反対側の角を選んでください。";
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
      advice.textContent = "最初の角から少し離れた場所を選んでください。";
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
      markArea.textContent = "元の写真を閉じる";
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
  preview.addEventListener("click", ({ clientX, clientY }) => {
    const rect = preview.getBoundingClientRect();
    selectCorner({
      x: clamp((clientX - rect.left) / rect.width, 0, 1),
      y: clamp((clientY - rect.top) / rect.height, 0, 1),
    });
  });
  preview.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      selectCorner(cursor);
      return;
    }

    const movement = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!movement) return;
    event.preventDefault();
    cursor = { x: clamp(cursor.x + movement[0] * 0.04, 0, 1), y: clamp(cursor.y + movement[1] * 0.04, 0, 1) };
    drawPicker();
  });
  apply.addEventListener("click", () => {
    if (!recommended) return;
    framing.querySelector(`[value="${recommended.fit}"]`).checked = true;
    position.value = String(recommended.position);
    markArea.focus();
    changeLayout();
  });
  markBefore.addEventListener("click", () => {
    if (!prepared || mode === "carousel") return;
    const previous = references.get(comparisonKey());
    if (previous) URL.revokeObjectURL(previous.url);
    references.set(comparisonKey(), { source: activeSource(), url: URL.createObjectURL(prepared) });
    refresh();
    showStatus("最初の一枚に指定しました。次の写真を選ぶか、カメラで撮影してください。");
  });
  clearBefore.addEventListener("click", () => {
    const reference = references.get(comparisonKey());
    if (!reference) return;
    URL.revokeObjectURL(reference.url);
    references.delete(comparisonKey());
    markBefore.focus();
    refresh();
  });

  function dispose() {
    references.forEach(({ url }) => URL.revokeObjectURL(url));
    references.clear();
    updateAfter(null);
    closePicker();
  }

  return { refresh, dispose };
})();

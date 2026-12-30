"use strict";

// The controls that blur the background: how strongly, and what stays sharp. The subject is looked for when they are
// first used, and a tap on the picture adds or takes away one person or thing.
const backgroundTools = (() => {
  const panel = document.querySelector("#tool-background");
  const amount = document.querySelector("#background-amount");
  const value = document.querySelector("#background-value");
  const status = document.querySelector("#background-status");
  const reset = document.querySelector("#reset-background");
  const resetPicks = document.querySelector("#reset-picks");
  const picker = document.querySelector("#background-picker");
  const drawing = picker.getContext("2d");
  const help = t(status.textContent);
  const largestPicker = 900;
  // How long a tap shows what stays sharp while the blur is on.
  const showingTime = 1200;
  const finder = createPhotoFinder(backgroundOutline.find);
  const picks = createBackgroundPicks({
    automatic: (item) => finder.hasFailed(item) ? null : finder.result(item),
    onChange: showPick,
  });
  let source = null;
  let shownAmount = 0;
  let isShowing = false;
  let showingTimer;
  let cursor = null;

  // Null while nothing is known to stay sharp.
  function outline(item) {
    const picked = picks.outline(item);
    return picked === undefined ? finder.result(item) ?? null : picked;
  }

  function isLooking(item) {
    return finder.isLooking(item) || picks.isWorking(item);
  }

  function message(background) {
    if (!source) return help;
    if (finder.isLooking(source)) return t("主役を探しています。");
    if (picks.isWorking(source)) return t("タップした所を調べています。");
    if (picks.problem(source) === "failed") return t("タップした所を調べられませんでした。通信を確かめて、もう一度タップしてください。");
    if (picks.problem(source)) return t("タップした所の人や物を見分けられませんでした。少しずらしてタップしてください。");
    if (picks.outline(source) === null) return t("残す人や物がないため、ぼかしていません。写真をタップして選んでください。");
    if (!outline(source)) {
      if (finder.hasFailed(source)) return t("主役を調べられませんでした。通信を確かめて、もう一度操作してください。");
      return finder.result(source) === undefined ? help : t("主役が見つからないため、ぼかしていません。写真をタップして、残す人や物を選んでください。");
    }
    return background ? t("背景をぼかしました。写真をタップすると、残す人や物を足したり外したりできます。")
      : t("明るい所を残します。写真をタップすると足したり外したりでき、つまみで背景をぼかせます。");
  }

  // Darken what gets blurred, unless the blur itself shows it, and mark the taps that are being looked at.
  function drawPicker() {
    const place = source && !panel.hidden && photoDrawing.place(canvas);
    picker.hidden = !place;
    if (!place) return;
    const { width, height } = limitedSize(canvas.width, canvas.height, largestPicker);
    if (picker.width !== width) picker.width = width;
    if (picker.height !== height) picker.height = height;
    const scale = width / canvas.width;
    const kept = outline(source);
    drawing.clearRect(0, 0, width, height);
    if (kept && (!shownAmount || isShowing)) {
      drawing.save();
      drawing.scale(scale, scale);
      drawing.beginPath();
      drawing.rect(...place.destination);
      drawing.clip();
      drawing.fillStyle = "#101a16a6";
      drawing.fillRect(...place.destination);
      drawing.globalCompositeOperation = "destination-out";
      const { a, b, c, d, e, f } = place.matrix;
      drawing.transform(a, b, c, d, e, f);
      drawing.drawImage(kept, 0, 0, 1, 1);
      drawing.restore();
    }
    for (const point of [...picks.points(source), ...cursor ? [cursor] : []]) {
      const { x, y } = place.matrix.transformPoint(point);
      drawPickedPoint(drawing, x * scale, y * scale, Math.max(width, height) / 90);
    }
  }

  function refresh(item, background) {
    if (item !== source) {
      cursor = null;
      isShowing = false;
    }
    source = item;
    if (source && !panel.hidden) finder.prepare(source);
    if (panel.hidden) picks.rest();
    shownAmount = item ? background : 0;
    amount.disabled = !item;
    amount.value = String(shownAmount);
    value.value = `${shownAmount}%`;
    reset.disabled = !shownAmount;
    resetPicks.hidden = !source || picks.outline(source) === undefined;
    showText(status, message(shownAmount));
    drawPicker();
  }

  function showPick(item) {
    if (item === source) {
      isShowing = true;
      clearTimeout(showingTimer);
      showingTimer = setTimeout(() => {
        isShowing = false;
        drawPicker();
      }, showingTime);
    }
    photoAdjustments.update(item, "background");
  }

  function pickAt(point) {
    if (!source || point.x < 0 || point.y < 0 || point.x > 1 || point.y > 1) return;
    finder.look(source);
    picks.tap(source, point);
    // Saving waits for what was tapped.
    photoAdjustments.update(source, "background");
  }

  amount.addEventListener("input", () => {
    if (!source) return;
    if (amount.valueAsNumber) finder.look(source);
    photoAdjustments.suggest({ background: amount.valueAsNumber }, true);
  });
  reset.addEventListener("click", () => {
    amount.focus();
    photoAdjustments.suggest({ background: 0 });
  });
  resetPicks.addEventListener("click", () => {
    amount.focus();
    picks.forget(source);
    showPick(source);
  });
  picker.addEventListener("click", ({ clientX, clientY }) => {
    const place = source && photoDrawing.place(canvas);
    if (!place) return;
    // The picture keeps its shape inside the frame, which may leave room beside it.
    const bounds = picker.getBoundingClientRect();
    const scale = Math.min(bounds.width / canvas.width, bounds.height / canvas.height);
    const x = (clientX - bounds.left - bounds.width / 2) / scale + canvas.width / 2;
    const y = (clientY - bounds.top - bounds.height / 2) / scale + canvas.height / 2;
    const [left, top, width, height] = place.destination;
    if (x < left || y < top || x > left + width || y > top + height) return;
    cursor = null;
    pickAt(place.matrix.inverse().transformPoint({ x, y }));
  });
  picker.addEventListener("keydown", (event) => {
    const step = arrowSteps[event.key];
    const isPick = event.key === "Enter" || event.key === " ";
    if (!step && !isPick) return;
    event.preventDefault();
    if (isPick && cursor) {
      pickAt(cursor);
      return;
    }
    cursor = { x: clamp((cursor?.x ?? 0.5) + (step?.x ?? 0), 0, 1), y: clamp((cursor?.y ?? 0.5) + (step?.y ?? 0), 0, 1) };
    drawPicker();
  });
  picker.addEventListener("blur", () => {
    cursor = null;
    drawPicker();
  });

  finder.onChange((item) => {
    picks.run();
    photoAdjustments.update(item, "background");
  });

  return { refresh, isLooking, outline };
})();

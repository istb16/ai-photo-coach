"use strict";

(() => {
  const input = document.querySelector("#receipt-input");
  const add = document.querySelector("#receipt-add");
  const count = document.querySelector("#receipt-count");
  const list = document.querySelector("#receipt-list");
  const fields = document.querySelector("#receipt-fields");
  const date = document.querySelector("#receipt-date");
  const dateHelp = document.querySelector("#receipt-date-help");
  const useDate = document.querySelector("#receipt-use-date");
  const color = document.querySelector("#receipt-color");
  const useColor = document.querySelector("#receipt-use-color");
  const note = document.querySelector("#receipt-note");
  const designControls = document.querySelector("#receipt-design-controls");
  const design = document.querySelector("#receipt-design");
  const randomDesign = document.querySelector("#receipt-random-design");
  const preview = document.querySelector("#receipt-preview");
  const cropControls = document.querySelector("#receipt-crop-controls");
  const cropPhoto = document.querySelector("#receipt-crop-photo");
  const cropHelp = document.querySelector("#receipt-crop-help");
  const cropAdjust = document.querySelector("#receipt-crop-adjust");
  const cropLabel = document.querySelector("#receipt-crop-label");
  const cropPosition = document.querySelector("#receipt-crop-position");
  const cropReset = document.querySelector("#receipt-crop-reset");
  const status = document.querySelector("#receipt-status");
  const save = document.querySelector("#receipt-save");
  const share = document.querySelector("#receipt-share");
  const maxPhotos = 8;
  const items = [];
  const readPhotos = createPhotoReader(items, {
    onRead(item, original, day) {
      const image = thumbnail(original);
      item.result = { name: item.name, image, tint: photoColor(image), day, position: { x: 0.5, y: 0.5 } };
      item.feedback.textContent = t("レシートに使用");
    },
    onFail: ({ feedback }) => { feedback.textContent = t("読み込めませんでした。"); },
    onSettled: refresh,
  });
  let limited = false;
  let manualDate = false;
  let manualColor = false;
  let designChosen = false;
  let revision = 0;
  let renderFrame;
  let renderTimer;
  let prepared = null;
  let displayedResults = [];
  let selectedCrop;
  let cropLayout;
  let cropAxis;

  function thumbnail(image) {
    const canvas = document.createElement("canvas");
    Object.assign(canvas, limitedSize(image.naturalWidth, image.naturalHeight, 900));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function photoColor(image) {
    const pixels = samplePixels(image, 32);
    const groups = new Map();
    let best;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] < 128) continue;
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
      if (!groups.has(key)) groups.set(key, { count: 0, red: 0, green: 0, blue: 0 });
      const group = groups.get(key);
      group.count += 1;
      group.red += r;
      group.green += g;
      group.blue += b;
      if (!best || group.count > best.count) best = group;
    }
    return best ? [best.red, best.green, best.blue].map((channel) => channel / best.count) : null;
  }

  function hex(channels) {
    return "#" + channels.map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("");
  }

  function initialDesign(results) {
    if (results.length >= 6) return "film";
    if (results.length === 1 && results[0].image.height > results[0].image.width) return "magazine";
    return "gallery";
  }

  function syncCrop() {
    const index = displayedResults.indexOf(selectedCrop);
    const frame = cropLayout?.frames[index];
    cropAxis = frame ? receiptDesign.photoPlacement(selectedCrop.image, frame).axis : null;
    cropAdjust.hidden = !cropAxis;
    cropHelp.textContent = cropAxis === "x" ? t("左端から右端まで、残す範囲を動かせます。")
      : cropAxis === "y" ? t("上端から下端まで、残す範囲を動かせます。")
      : t("この枠には写真全体が入っています。");
    if (!cropAxis) return;
    cropLabel.textContent = cropAxis === "x" ? t("残す位置（左右）") : t("残す位置（上下）");
    cropPosition.value = Math.round(selectedCrop.position[cropAxis] * 100);
  }

  function showCropControls(results, layout) {
    if (results.length !== displayedResults.length || results.some((result, index) => result !== displayedResults[index])) {
      displayedResults = results;
      if (!results.includes(selectedCrop)) [selectedCrop] = results;
      cropPhoto.replaceChildren(...results.map(({ name }, index) => new Option(`${index + 1}. ${name}`, index)));
      cropPhoto.selectedIndex = results.indexOf(selectedCrop);
    }
    cropLayout = layout;
    cropControls.hidden = !results.length;
    cropPhoto.disabled = cropPosition.disabled = cropReset.disabled = !layout;
    syncCrop();
  }

  function schedule(results, pending, adjusting = false) {
    const expected = ++revision;
    cancelAnimationFrame(renderFrame);
    clearTimeout(renderTimer);
    prepared = null;
    save.disabled = true;
    share.hidden = true;
    if (pending) {
      preview.hidden = true;
      cropControls.hidden = true;
      cropPhoto.disabled = cropPosition.disabled = cropReset.disabled = true;
    } else if (!results.length) {
      preview.hidden = true;
      showCropControls([], null);
    } else if (!adjusting) {
      cropPhoto.disabled = cropPosition.disabled = cropReset.disabled = true;
    }
    if (pending) {
      status.textContent = t("写真を読み込んでいます。");
      return;
    }
    if (!results.length) {
      preview.width = preview.height = 0;
      status.textContent = items.length ? t("読み込める写真を追加すると、レシートを作れます。") : t("写真を選ぶと、ここにレシートが表示されます。");
      return;
    }
    if (!adjusting) status.textContent = t("レシートを準備しています。");
    function renderFailed() {
      if (expected !== revision) return;
      status.textContent = t("レシートを作れませんでした。写真を選び直してください。");
    }
    renderFrame = requestAnimationFrame(() => {
      try {
        const layout = receiptDesign.draw(preview, results.map(({ image }) => image), {
          style: design.value,
          date: date.value,
          note: note.value,
          color: color.value,
          positions: results.map(({ position }) => position),
        });
        preview.hidden = false;
        showCropControls(results, layout);
        renderTimer = setTimeout(async () => {
          try {
            const jpeg = await encodeJPEG(preview);
            if (expected !== revision) return;
            prepared = jpegFile(jpeg, "ai-photo-coach-memory-receipt.jpg");
            save.disabled = false;
            share.hidden = !canShareFile(prepared);
            status.textContent = `JPEG · 1080 × 1440 px · ${design.selectedOptions[0].textContent}`;
          } catch {
            renderFailed();
          }
        }, 120);
      } catch {
        renderFailed();
      }
    });
  }

  function refresh() {
    const results = items.flatMap(({ result }) => result ? [result] : []);
    const { dates, label } = captureDates(results);
    if (!manualDate) date.value = label;
    const palette = results.flatMap(({ tint }) => tint ? [tint] : []);
    if (!manualColor) {
      color.value = palette.length ? hex([0, 1, 2].map((index) =>
        palette.reduce((sum, tint) => sum + tint[index], 0) / palette.length)) : "#31534a";
    }
    useDate.hidden = !manualDate || !dates.length;
    dateHelp.textContent = dates.length
      ? t("撮影日を確認できた写真 {count}枚。変更するか、空欄にして省けます。", { count: dates.length })
      : t("写真から確認できる撮影日はありません。日付は入力するか、空欄のまま省けます。");
    list.hidden = !items.length;
    items.forEach((item, index) => {
      item.title.textContent = `${index + 1}. ${item.name}`;
      item.previous.disabled = index === 0;
      item.next.disabled = index === items.length - 1;
    });
    fields.hidden = !results.length;
    add.disabled = items.length >= maxPhotos;
    const failed = items.filter((item) => item.failed).length;
    const pending = items.length - results.length - failed;
    const parts = [t("選択 {count} / {max}枚", { count: items.length, max: maxPhotos }), t("読み取り済み {count}枚", { count: results.length })];
    designControls.hidden = !results.length;
    if (!pending && results.length && !designChosen) {
      design.value = initialDesign(results);
      designChosen = true;
    }
    if (pending) parts.push(t("読み取り中 {count}枚", { count: pending }));
    if (failed) parts.push(t("読み込めない写真 {count}枚", { count: failed }));
    if (limited) parts.push(t("上限を超えた写真は追加していません"));
    count.textContent = parts.join(" · ");
    schedule(results, pending);
  }

  function move(item, offset) {
    const index = items.indexOf(item);
    const neighbor = items[index + offset];
    if (!neighbor) return;
    items.splice(index, 1);
    items.splice(index + offset, 0, item);
    list.insertBefore(item.row, offset < 0 ? neighbor.row : neighbor.row.nextElementSibling);
    refresh();
    const current = offset < 0 ? item.previous : item.next;
    const opposite = offset < 0 ? item.next : item.previous;
    (current.disabled ? opposite : current).focus();
  }

  function entry(file) {
    const row = document.createElement("li");
    const text = document.createElement("div");
    const name = document.createElement("strong");
    const feedback = document.createElement("p");
    feedback.textContent = t("読み取り待ち");
    text.append(name, feedback);
    const item = { file, name: file.name, title: name, feedback, row };
    const actions = document.createElement("div");
    actions.className = "receipt-photo-actions";
    item.previous = button(t("前へ"), () => move(item, -1));
    item.next = button(t("後ろへ"), () => move(item, 1));
    item.previous.setAttribute("aria-label", t("{name}を前へ", { name: file.name }));
    item.next.setAttribute("aria-label", t("{name}を後ろへ", { name: file.name }));
    const remove = button(t("除外"), () => {
      const neighbor = row.nextElementSibling ?? row.previousElementSibling;
      items.splice(items.indexOf(item), 1);
      row.remove();
      limited = false;
      if (!items.length) {
        manualDate = manualColor = designChosen = false;
        design.selectedIndex = 0;
        note.value = "";
      }
      refresh();
      (neighbor?.querySelector("button:not(:disabled)") ?? add).focus();
    });
    remove.setAttribute("aria-label", t("{name}をレシートから除外", { name: file.name }));
    actions.append(item.previous, item.next, remove);
    row.append(text, actions);
    list.append(row);
    return item;
  }

  add.addEventListener("click", () => input.click());
  onFilesChosen(input, (files) => {
    const accepted = files.slice(0, maxPhotos - items.length);
    limited = accepted.length < files.length;
    items.push(...accepted.map(entry));
    refresh();
    readPhotos();
  });
  date.addEventListener("input", () => {
    manualDate = true;
    refresh();
  });
  useDate.addEventListener("click", () => {
    manualDate = false;
    refresh();
    date.focus();
  });
  color.addEventListener("input", () => {
    manualColor = true;
    refresh();
  });
  useColor.addEventListener("click", () => {
    manualColor = false;
    refresh();
  });
  note.addEventListener("input", refresh);
  design.addEventListener("change", () => {
    designChosen = true;
    refresh();
  });
  randomDesign.addEventListener("click", () => {
    const offset = 1 + Math.floor(Math.random() * (design.options.length - 1));
    design.selectedIndex = (design.selectedIndex + offset) % design.options.length;
    designChosen = true;
    refresh();
  });
  cropPhoto.addEventListener("change", () => {
    selectedCrop = displayedResults[cropPhoto.selectedIndex];
    syncCrop();
  });
  cropPosition.addEventListener("input", () => {
    if (!cropAxis) return;
    selectedCrop.position[cropAxis] = Number(cropPosition.value) / 100;
    schedule(displayedResults, false, true);
  });
  cropReset.addEventListener("click", () => {
    if (!cropAxis) return;
    selectedCrop.position[cropAxis] = 0.5;
    cropPosition.value = "50";
    schedule(displayedResults, false, true);
  });
  save.addEventListener("click", () => {
    if (prepared) saveImage(prepared);
  });
  share.addEventListener("click", async () => {
    const file = prepared;
    if (!file || await shareFile(file)) return;
    if (prepared === file) status.textContent = t("共有を開けませんでした。レシートを保存してから共有できます。");
  });
  document.querySelector("#receipt-cancel").addEventListener("click", () => {
    items.length = 0;
    list.replaceChildren();
    limited = manualDate = manualColor = designChosen = false;
    design.selectedIndex = 0;
    note.value = "";
    refresh();
    showView("editor");
  });
  refresh();
})();

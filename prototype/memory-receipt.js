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
  const preview = document.querySelector("#receipt-preview");
  const status = document.querySelector("#receipt-status");
  const save = document.querySelector("#receipt-save");
  const share = document.querySelector("#receipt-share");
  const font = '-apple-system, "Hiragino Sans", system-ui, sans-serif';
  const maxPhotos = 4;
  const items = [];
  let processing = false;
  let limited = false;
  let manualDate = false;
  let manualColor = false;
  let revision = 0;
  let renderTimer;
  let prepared = null;

  function thumbnail(image) {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 900 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function photoColor(image) {
    const sample = document.createElement("canvas");
    sample.width = sample.height = 32;
    const drawing = sample.getContext("2d", { willReadFrequently: true });
    drawing.drawImage(image, 0, 0, 32, 32);
    const pixels = drawing.getImageData(0, 0, 32, 32).data;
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

  function drawPhoto(context, image, x, y, width, height) {
    context.fillStyle = "#e8e4da";
    context.fillRect(x, y, width, height);
    const scale = Math.min(width / image.width, height / image.height);
    const w = image.width * scale, h = image.height * scale;
    context.drawImage(image, x + (width - w) / 2, y + (height - h) / 2, w, h);
  }

  function drawNote(context, text) {
    context.font = `400 35px ${font}`;
    let y = 1193;
    let line = "";
    for (const character of text) {
      if (line && context.measureText(line + character).width > 890) {
        context.fillText(line, 94, y, 890);
        y += 44;
        line = "";
      }
      line += character;
    }
    context.fillText(line, 94, y, 890);
  }

  function drawReceipt(results) {
    preview.width = 1080;
    preview.height = 1440;
    const context = preview.getContext("2d");
    context.imageSmoothingQuality = "high";
    context.fillStyle = "#e5e8e1";
    context.fillRect(0, 0, 1080, 1440);
    context.fillStyle = "#fffcf4";
    context.fillRect(42, 42, 996, 1356);
    context.fillStyle = color.value;
    context.fillRect(42, 42, 996, 14);
    context.save();
    context.globalAlpha = 0.18;
    context.fillRect(42, 56, 996, 228);
    context.restore();
    context.fillStyle = "#24342e";
    context.font = `700 72px ${font}`;
    context.fillText("思い出レシート", 94, date.value.trim() ? 164 : 198);
    if (date.value.trim()) {
      context.font = `500 39px ${font}`;
      context.fillText(date.value.trim(), 94, 231, 890);
    }
    context.strokeStyle = "#9b9b8e";
    context.setLineDash([12, 9]);
    context.beginPath();
    context.moveTo(94, 300);
    context.lineTo(986, 300);
    context.stroke();
    context.setLineDash([]);

    const single = results.length === 1;
    const width = single ? 890 : 434;
    const height = single ? 708 : results.length === 2 ? 630 : 340;
    results.forEach(({ image }, index) => {
      const lastOfThree = results.length === 3 && index === 2;
      const x = lastOfThree ? (1080 - width) / 2 : 94 + (index % 2) * 456;
      const y = 331 + Math.floor(index / 2) * (height + 20);
      drawPhoto(context, image, x, y, width, height);
    });
    const palette = results.flatMap(({ tint }) => tint ? [hex(tint)] : []);
    const widthPerColor = 890 / Math.max(1, palette.length);
    for (const [index, swatch] of palette.entries()) {
      context.fillStyle = swatch;
      context.fillRect(94 + index * widthPerColor, 1093, widthPerColor, 28);
    }
    context.fillStyle = "#24342e";
    drawNote(context, note.value.trim().replace(/\s+/g, " "));
  }

  function schedule(results, pending) {
    const expected = ++revision;
    clearTimeout(renderTimer);
    prepared = null;
    save.disabled = true;
    share.hidden = true;
    preview.hidden = true;
    if (pending) {
      status.textContent = "写真を読み込んでいます。";
      return;
    }
    if (!results.length) {
      preview.width = preview.height = 0;
      status.textContent = items.length ? "読み込める写真を追加すると、レシートを作れます。" : "写真を選ぶと、ここにレシートが表示されます。";
      return;
    }
    status.textContent = "レシートを準備しています。";
    renderTimer = setTimeout(async () => {
      try {
        drawReceipt(results);
        const jpeg = await encode(preview);
        if (expected !== revision) return;
        prepared = new File([jpeg], "ai-photo-coach-memory-receipt.jpg", { type: "image/jpeg" });
        preview.hidden = false;
        save.disabled = false;
        share.hidden = !navigator.share || !navigator.canShare?.({ files: [prepared] });
        status.textContent = "JPEG · 1080 × 1440 px";
      } catch {
        if (expected === revision) status.textContent = "レシートを作れませんでした。写真を選び直してください。";
      }
    }, 120);
  }

  function refresh() {
    const results = items.flatMap(({ result }) => result ? [result] : []);
    const dates = results.map(({ day }) => day).filter(Boolean).sort();
    const start = dates[0] ?? "";
    const end = dates.at(-1) ?? "";
    if (!manualDate) date.value = start === end ? start : `${start}〜${end}`;
    const palette = results.flatMap(({ tint }) => tint ? [tint] : []);
    if (!manualColor) {
      color.value = palette.length ? hex([0, 1, 2].map((index) =>
        palette.reduce((sum, tint) => sum + tint[index], 0) / palette.length)) : "#31534a";
    }
    useDate.hidden = !manualDate || !dates.length;
    dateHelp.textContent = dates.length
      ? `撮影日を確認できた写真 ${dates.length}枚。変更するか、空欄にして省けます。`
      : "写真から確認できる撮影日はありません。日付は入力するか、空欄のまま省けます。";
    list.hidden = !items.length;
    fields.hidden = !results.length;
    add.disabled = items.length >= maxPhotos;
    const failed = items.filter((item) => item.failed).length;
    const pending = items.length - results.length - failed;
    const parts = [`選択 ${items.length} / ${maxPhotos}枚`, `読み取り済み ${results.length}枚`];
    if (pending) parts.push(`読み取り中 ${pending}枚`);
    if (failed) parts.push(`読み込めない写真 ${failed}枚`);
    if (limited) parts.push("上限を超えた写真は追加していません");
    count.textContent = parts.join(" · ");
    schedule(results, pending);
  }

  async function process() {
    if (processing) return;
    processing = true;
    try {
      let item;
      while ((item = items.find((entry) => entry.file))) {
        const file = item.file;
        item.file = null;
        let resource;
        try {
          const header = await file.slice(0, 256 * 1024).arrayBuffer();
          if (!items.includes(item)) continue;
          resource = openImage({ file });
          await resource.image.decode();
          if (!items.includes(item)) continue;
          const image = thumbnail(resource.image);
          item.result = { image, tint: photoColor(image), day: jpegCaptureDay(header) };
          item.feedback.textContent = "レシートに使用";
        } catch {
          item.failed = true;
          item.feedback.textContent = "読み込めませんでした。";
        } finally {
          releaseImage(resource);
          refresh();
        }
      }
    } finally {
      processing = false;
    }
  }

  function entry(file) {
    const row = document.createElement("li");
    const text = document.createElement("div");
    const name = document.createElement("strong");
    const feedback = document.createElement("p");
    name.textContent = file.name;
    feedback.textContent = "読み取り待ち";
    text.append(name, feedback);
    const item = { file, feedback };
    const remove = button("除外", () => {
      const neighbor = row.nextElementSibling ?? row.previousElementSibling;
      items.splice(items.indexOf(item), 1);
      row.remove();
      limited = false;
      if (!items.length) {
        manualDate = manualColor = false;
        note.value = "";
      }
      refresh();
      (neighbor?.querySelector("button") ?? add).focus();
    });
    remove.setAttribute("aria-label", `${file.name}をレシートから除外`);
    row.append(text, remove);
    list.append(row);
    return item;
  }

  add.addEventListener("click", () => input.click());
  input.addEventListener("change", () => {
    const files = Array.from(input.files);
    input.value = "";
    if (!files.length) return;
    const accepted = files.slice(0, maxPhotos - items.length);
    limited = accepted.length < files.length;
    items.push(...accepted.map(entry));
    refresh();
    process();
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
  save.addEventListener("click", () => {
    if (prepared) downloadFile(prepared, prepared.name);
  });
  share.addEventListener("click", async () => {
    const file = prepared;
    if (!file) return;
    try {
      await navigator.share({ files: [file] });
    } catch (error) {
      if (prepared === file && error.name !== "AbortError") {
        status.textContent = "共有を開けませんでした。レシートを保存してから共有できます。";
      }
    }
  });
  document.querySelector("#receipt-cancel").addEventListener("click", () => {
    items.length = 0;
    list.replaceChildren();
    limited = manualDate = manualColor = false;
    note.value = "";
    refresh();
    showView("editor");
  });
  refresh();
})();

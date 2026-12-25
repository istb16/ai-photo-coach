"use strict";

function jpegCaptureDay(buffer) {
  const data = new DataView(buffer);
  if (data.byteLength < 4 || data.getUint16(0) !== 0xffd8) return null;
  // Read only EXIF's DateTimeOriginal from the JPEG header, never infer it from the file timestamp.
  for (let offset = 2; offset + 4 <= data.byteLength;) {
    const marker = data.getUint16(offset);
    if (marker === 0xffda || marker === 0xffd9 || (marker & 0xff00) !== 0xff00) break;
    if (marker === 0xffff) {
      offset += 1;
      continue;
    }
    const length = data.getUint16(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > data.byteLength) break;
    const name = offset + 4;
    if (marker === 0xffe1 && length >= 16 && data.getUint32(name) === 0x45786966 && data.getUint16(name + 4) === 0) {
      return exifCaptureDay(new DataView(buffer, name + 6, end - name - 6));
    }
    offset = end;
  }
  return null;
}

function exifCaptureDay(data) {
  const byteOrder = data.getUint16(0);
  if (byteOrder !== 0x4949 && byteOrder !== 0x4d4d) return null;
  const little = byteOrder === 0x4949;
  const u16 = (offset) => data.getUint16(offset, little);
  const u32 = (offset) => data.getUint32(offset, little);
  if (u16(2) !== 42) return null;

  function findEntry(offset, tag) {
    if (offset < 8 || offset + 2 > data.byteLength) return -1;
    const count = u16(offset);
    if (offset + 2 + count * 12 > data.byteLength) return -1;
    for (let i = 0; i < count; i += 1) {
      const entry = offset + 2 + i * 12;
      if (u16(entry) === tag) return entry;
    }
    return -1;
  }

  const exif = findEntry(u32(4), 0x8769);
  if (exif < 0 || u16(exif + 2) !== 4 || u32(exif + 4) !== 1) return null;
  const entry = findEntry(u32(exif + 8), 0x9003);
  if (entry < 0 || u16(entry + 2) !== 2 || u32(entry + 4) !== 20) return null;
  const offset = u32(entry + 8);
  if (offset < 8 || offset + 20 > data.byteLength) return null;
  const value = Array.from(new Uint8Array(data.buffer, data.byteOffset + offset, 20),
    (byte) => String.fromCharCode(byte)).join("");
  const match = /^([1-9]\d{3}):(\d{2}):(\d{2}) (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\0$/.exec(value);
  if (!match) return null;
  const [, year, month, day] = match;
  const iso = `${year}-${month}-${day}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(iso) ? iso : null;
}

function observePracticePhoto(image, preview) {
  const base = 64;
  preview.width = base;
  preview.height = base;
  const context = preview.getContext("2d", { colorSpace: "srgb", willReadFrequently: true });
  if (!context) throw new Error("Canvas unavailable");
  context.drawImage(image, 0, 0, base, base);
  const pixels = context.getImageData(0, 0, base, base).data;
  let luma = 0;
  let opacity = 0;
  let colored = 0;
  let redArea = 0;
  let blueArea = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const red = pixels[i];
    const green = pixels[i + 1];
    const blue = pixels[i + 2];
    const alpha = pixels[i + 3] / 255;
    luma += alpha * (0.2126 * red + 0.7152 * green + 0.0722 * blue);
    opacity += alpha;
    const peak = Math.max(red, green, blue);
    const chroma = peak - Math.min(red, green, blue);
    if (chroma < 45) continue;
    colored += alpha;
    // Hue in sixths of the color wheel. Green pixels do not vote red or blue.
    const hue = peak === red ? ((green - blue) / chroma + 6) % 6
      : peak === green ? 2 + (blue - red) / chroma : 4 + (red - green) / chroma;
    if (hue <= 0.5 || hue >= 5.5) redArea += alpha;
    if (hue >= 3.25 && hue <= 4.5) blueArea += alpha;
  }
  const color = !opacity ? "unknown" : colored < opacity * 0.15 ? "other"
    : redArea >= colored * 0.6 ? "warm" : blueArea >= colored * 0.6 ? "cool" : "other";
  const subject = opacity >= base * base * 0.98 ? findSubject(pixels, base, base) : null;
  const x = subject ? subject.left + subject.width / 2 : null;
  const position = x === null ? "unknown" : x < 1 / 3 ? "left" : x > 2 / 3 ? "right" : "center";
  const ratio = image.naturalWidth / image.naturalHeight;
  const shape = ratio < 0.97 ? "portrait" : ratio > 1.03 ? "landscape" : "square";
  const mean = opacity ? Math.round(luma / opacity) : null;

  const width = Math.max(1, Math.round(base * Math.min(1, ratio)));
  const height = Math.max(1, Math.round(base * Math.min(1, 1 / ratio)));
  preview.width = width;
  preview.height = height;
  context.drawImage(image, 0, 0, width, height);
  return { mean, color, position, shape };
}

(() => {
  const input = document.querySelector("#practice-input");
  const add = document.querySelector("#practice-add");
  const clear = document.querySelector("#practice-clear");
  const list = document.querySelector("#practice-list");
  const count = document.querySelector("#practice-count");
  const period = document.querySelector("#practice-period");
  const limits = document.querySelector("#practice-limits");
  const summary = document.querySelector("#practice-summary");
  const exercise = document.querySelector("#practice-exercise");
  const task = document.querySelector("#practice-task");
  const genreSelect = document.querySelector("#practice-genre");
  const missionSelect = document.querySelector("#practice-mission");
  const missionInstruction = document.querySelector("#mission-instruction");
  const missions = {
    light: {
      genre: "auto",
      instruction: "窓や照明の方から、主役に光が当たる角度を探して撮ります。",
      review: "光の向きの振り返り。主役の見せたい部分に光が当たり、明るすぎる部分が目立たないか確認しましょう。",
    },
    space: {
      genre: "object",
      intent: "left",
      instruction: "小物を左の三分割線に寄せて、右に余白を残します。",
      review: "余白の振り返り。小物の形が切れず、右の余白に主役より目立つものが入っていないか確認しましょう。",
    },
    horizon: {
      genre: "landscape",
      intent: "sky",
      instruction: "水平線を下の三分割線に寄せて、空を広く撮ります。",
      review: "水平線の振り返り。水平線の傾きと、空が入ったことで風景の印象がどう変わったかを確認しましょう。",
    },
  };
  const maxPhotos = 12;
  const items = [];
  let processing = false;
  let notice = "";
  let thirdsExercise = false;

  const shapes = { portrait: "縦長", landscape: "横長", square: "正方形に近い" };
  const colors = { warm: "赤系が多め", cool: "青系が多め", other: "赤・青の偏りが小さい", unknown: "色不明" };
  const positions = { left: "左寄り", center: "中央", right: "右寄り", unknown: "判定を保留" };
  const thirdsIntents = { object: "left", person: "upper", food: "thirds", plush: "place", landscape: "sky" };

  function entry(file) {
    const item = { file, information: null, failed: false };
    const row = document.createElement("li");
    const preview = document.createElement("canvas");
    preview.hidden = true;
    preview.setAttribute("aria-hidden", "true");
    const description = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = file.name;
    const detail = document.createElement("p");
    detail.textContent = "読み取り待ち";
    description.append(name, detail);
    const remove = button("除外", () => {
      const next = row.nextElementSibling ?? row.previousElementSibling;
      items.splice(items.indexOf(item), 1);
      row.remove();
      notice = "";
      refresh();
      (next?.querySelector("button") ?? add).focus();
    });
    remove.setAttribute("aria-label", `${file.name}を除外`);
    row.append(preview, description, remove);
    list.append(row);
    return Object.assign(item, { row, preview, detail });
  }

  async function processPhotos() {
    if (processing) return;
    processing = true;
    try {
      let item;
      while ((item = items.find(({ file }) => file))) {
        const file = item.file;
        item.file = null;
        item.detail.textContent = "読み取り中";
        const resource = openImage({ file });
        try {
          const header = await file.slice(0, 256 * 1024).arrayBuffer();
          if (!items.includes(item)) continue;
          await resource.image.decode();
          if (!items.includes(item)) continue;
          const day = jpegCaptureDay(header);
          const info = observePracticePhoto(resource.image, item.preview);
          item.information = { ...info, day };
          item.preview.hidden = false;
          const light = info.mean === null ? "明るさ不明" : `明るさ ${info.mean}/255`;
          item.detail.textContent = `${shapes[info.shape]} · ${light} · ${colors[info.color]} · 位置 ${positions[info.position]}`;
        } catch {
          item.failed = true;
          item.detail.textContent = "読み込めません。別の写真を追加できます。";
        } finally {
          releaseImage(resource);
          refresh();
        }
      }
    } finally {
      processing = false;
    }
  }

  function refresh() {
    const analyzed = items.flatMap(({ information }) => information ? [information] : []);
    thirdsExercise = false;
    const total = analyzed.length;
    const failed = items.filter(({ failed }) => failed).length;
    const waiting = items.length - total - failed;
    add.disabled = items.length >= maxPhotos;
    clear.hidden = list.hidden = items.length === 0;
    const extra = [waiting ? `読み取り中 ${waiting}枚` : "", failed ? `読み込めない写真 ${failed}枚` : "", notice];
    count.textContent = `選択 ${items.length} / ${maxPhotos}枚 · 分析済み ${total}枚${extra.filter(Boolean).map((label) => ` · ${label}`).join("")}`;
    const dates = analyzed.map(({ day }) => day).filter(Boolean).sort();
    const first = dates[0];
    const last = dates.at(-1);
    const span = first === last ? first : `${first}〜${last}`;
    period.textContent = total ? (dates.length
      ? `確認できた撮影日 ${span}（${dates.length}枚 · 日付不明 ${total - dates.length}枚）`
      : `撮影日不明 ${total}枚。撮影日はJPEGのEXIFから確認します。`) : "";
    summary.hidden = exercise.hidden = total === 0;
    if (!total) {
      limits.textContent = "写真を選ぶと、傾向と練習が表示されます。";
      summary.replaceChildren();
      return;
    }
    const tally = (property, value) => analyzed.filter((result) => result[property] === value).length;
    const spread = Object.entries(shapes).map(([key, title]) => `${title} ${tally("shape", key)}枚`).join("、");
    const dark = analyzed.filter(({ mean }) => mean !== null && mean < 90).length;
    const bright = analyzed.filter(({ mean }) => mean !== null && mean >= 170).length;
    const centered = tally("position", "center");
    const unknown = tally("position", "unknown");
    const warm = tally("color", "warm");
    const cool = tally("color", "cool");
    const observations = [
      `縦横比　${spread}`,
      `明るさ　暗め ${dark}枚、明るめ ${bright}枚（0–255の画面上の値）`,
      `色　赤系が多め ${warm}枚、青系が多め ${cool}枚`,
      `位置の候補　左 ${tally("position", "left")}枚、中央 ${centered}枚、右 ${tally("position", "right")}枚、判定保留 ${unknown}枚`,
    ];
    summary.replaceChildren(...observations.map((message) => {
      const row = document.createElement("li");
      row.textContent = message;
      return row;
    }));
    const narrowSample = total < 3 ? " 枚数が少ないため、写真を足すと違いを見比べやすくなります。"
      : dates.length === total && first === last ? " 分析した写真は同じ撮影日のものです。"
      : Math.max(...Object.keys(shapes).map((shape) => tally("shape", shape))) === total
        ? " 分析した写真は同じ向きに偏っています。" : "";
    limits.textContent = `結果は今回選んだ写真に限ります。${narrowSample}`;
    if (total >= 3 && dark / total >= 0.6) {
      task.textContent = `暗めの写真が${dark}枚あります。同じ被写体を、今の向きと光が当たる向きで一枚ずつ撮り、見え方を比べてみましょう。`;
    } else if (centered >= 3 && centered / Math.max(1, total - unknown) >= 2 / 3) {
      thirdsExercise = true;
      task.textContent = `中央に位置の候補がある写真が${centered}枚あります。同じ被写体を、次は三分割線の近くに置いて一枚撮ってみましょう。`;
    } else if (total >= 3 && Math.max(warm, cool) / total >= 0.6) {
      task.textContent = `${warm > cool ? "赤系" : "青系"}が多めの写真が${Math.max(warm, cool)}枚あります。同じ被写体で、背景の色だけ変えて一枚撮ってみましょう。`;
    } else {
      task.textContent = "同じ被写体を、今の位置から一枚、少し引いて周りを入れた位置からもう一枚撮ってみましょう。";
    }
  }

  add.addEventListener("click", () => input.click());
  input.addEventListener("change", () => {
    const files = Array.from(input.files);
    input.value = "";
    if (!files.length) return;
    const accepted = files.slice(0, maxPhotos - items.length);
    notice = accepted.length < files.length ? "上限を超えた写真は追加していません" : "";
    items.push(...accepted.map(entry));
    refresh();
    processPhotos();
  });
  clear.addEventListener("click", () => {
    items.length = 0;
    notice = "";
    list.replaceChildren();
    refresh();
    add.focus();
  });
  function openPracticeCamera(genre, intent, mission = null) {
    const subject = subjectMode.querySelector(`[value="${genre}"]`);
    subject.checked = true;
    subject.dispatchEvent(new Event("change", { bubbles: true }));
    if (intent) {
      compositionIntent.value = intent;
      compositionIntent.dispatchEvent(new Event("change", { bubbles: true }));
    }
    showView("camera", mission);
  }

  document.querySelector("#practice-camera").addEventListener("click", () => {
    openPracticeCamera(genreSelect.value, thirdsExercise ? thirdsIntents[genreSelect.value] : null);
  });
  missionSelect.addEventListener("change", () => {
    missionInstruction.textContent = missions[missionSelect.value].instruction;
  });
  document.querySelector("#open-mission").addEventListener("click", () => {
    const mission = missions[missionSelect.value];
    openPracticeCamera(mission.genre, mission.intent, mission);
  });
  missionInstruction.textContent = missions[missionSelect.value].instruction;
  refresh();
})();

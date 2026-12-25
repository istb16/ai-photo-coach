"use strict";

const input = document.querySelector("#photo-input");
const pick = document.querySelector("#pick");
const sample = document.querySelector("#sample");
const photoStart = document.querySelector("#photo-start");
const startPick = document.querySelector("#start-pick");
const startSample = document.querySelector("#start-sample");
const editorPanel = document.querySelector("#editor-view");
const editorHeading = document.querySelector("#editor-heading");
const missionReview = document.querySelector("#mission-review");
const missionRetake = document.querySelector("#mission-retake");
const missionComparison = document.querySelector("#mission-comparison");
const missionFirst = document.querySelector("#mission-first");
const missionLatest = document.querySelector("#mission-latest");
const missionChoice = document.querySelector("#mission-choice");
const missionFirstChoice = missionChoice.querySelector('[value="first"]');
const missionLatestChoice = missionChoice.querySelector('[value="latest"]');
const editorWorkspace = document.querySelector("#editor-workspace");
const cameraModeButton = document.querySelector("#camera-mode");
const editModeButton = document.querySelector("#edit-mode");
const canvas = document.querySelector("#preview");
const previewFrame = document.querySelector(".preview-frame");
const emptyPreview = document.querySelector("#empty-preview");
const sourceSize = document.querySelector("#source-size");
const status = document.querySelector("#status");
const framing = document.querySelector("#framing");
const positionControls = document.querySelector("#position-controls");
const position = document.querySelector("#position");
const positionLabel = document.querySelector("#position-label");
const positionHint = document.querySelector("#position-hint");
const modes = document.querySelector("#output-modes");
const instagramOptions = document.querySelector("#instagram-options");
const postPhotos = document.querySelector("#post-photos");
const feedFormats = document.querySelector("#feed-formats");
const storyOptions = document.querySelector("#story-options");
const storyTitle = document.querySelector("#story-title");
const carouselControls = document.querySelector("#carousel-controls");
const carouselList = document.querySelector("#carousel-list");
const carouselCount = document.querySelector("#carousel-count");
const save = document.querySelector("#save");
const share = document.querySelector("#share");
const bundle = document.querySelector("#bundle");

const context = canvas.getContext("2d");
const maxPhotos = 4;
const example = { url: "sample.jpg" };
const secondExample = { url: "sample-second.jpg" };
const presets = {
  feed: { title: "Instagram投稿用に写真を整える", description: "投稿枠に残したいものを確認し、投稿用のJPEGを保存できます。" },
  story: { width: 1080, height: 1920, ratio: "9:16", title: "ストーリー用に写真を整える", description: "縦長の画面で写真の見せ方を選び、必要なら短い文字を添えられます。" },
  carousel: { width: 1080, height: 1440, ratio: "3:4", title: "Instagramの複数枚投稿を整える", description: "写真ごとに枠を調整し、スワイプして見せたい順番に並べて保存できます。" },
  original: { width: 4, height: 3, ratio: "元の比率", title: "通常の写真を保存する", description: "写真全体を元の比率で保存します。横向きで撮ると横長にできます。" },
};
const feedLayouts = {
  "3x4": { width: 1080, height: 1440, ratio: "3:4" },
  "4x5": { width: 1080, height: 1350, ratio: "4:5" },
  square: { width: 1080, height: 1080, ratio: "1:1" },
  landscape: { width: 1080, height: 566, ratio: "約1.91:1" },
};

function defaultFraming(fit) {
  return { fit, position: 50 };
}

function defaultSingleFraming() {
  return { feed: new Map(), story: { ...defaultFraming("contain"), title: "" } };
}

let mode = "feed";
let singleSource = null;
let feedFormat = "3x4";
let standardFraming = defaultSingleFraming();
const missionFramings = new WeakMap();
const missionPairs = new WeakMap();
let displayedMissionPair = null;
const originalSettings = defaultFraming("contain");
let carouselStarted = false;
let selectedEntry = null;
const entries = [];
let photo = null;
let requestId = 0;
let renderId = 0;
let encodeTimer;
let prepared = null;
let preparedZip = null;
let exporting = false;
const downloads = new Set();

function showStatus(message, error = false) {
  status.textContent = message;
  status.toggleAttribute("data-error", error);
}

function singleFraming() {
  return missionFramings.get(singleSource) ?? standardFraming;
}

function settings() {
  if (mode === "carousel") return selectedEntry;
  if (mode === "story") return singleFraming().story;
  if (mode === "original") return originalSettings;
  const { feed } = singleFraming();
  if (!feed.has(feedFormat)) feed.set(feedFormat, defaultFraming("cover"));
  return feed.get(feedFormat);
}

function activeSource() {
  return mode === "carousel" ? selectedEntry?.source : singleSource;
}

function syncEditorEntry() {
  const hasSource = Boolean(activeSource());
  const atStart = !editorPanel.hidden && !hasSource;
  const focusMoving = atStart
    ? editorPanel.contains(document.activeElement)
    : photoStart.contains(document.activeElement);
  photoStart.hidden = !atStart;
  editorHeading.hidden = !hasSource;
  editorWorkspace.hidden = !hasSource;
  cameraModeButton.hidden = atStart;
  editModeButton.hidden = atStart;
  if (focusMoving && !editorPanel.hidden) {
    document.querySelector(atStart ? "#start-title" : "#editor-title").focus({ preventScroll: true });
  }
}

function originalDimensions(width, height) {
  // Bound the canvas allocation on mobile WebKit while keeping supported camera frames intact.
  const scale = Math.min(1, 4096 / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function selectedLayout() {
  if (mode === "feed") return feedLayouts[feedFormat];
  if (mode !== "original" || !photo?.image.naturalWidth) return presets[mode];

  const { naturalWidth: width, naturalHeight: height } = photo.image;
  return { ...originalDimensions(width, height), ratio: "元の比率" };
}

function selectedOutputRatio() {
  const { width, height } = selectedLayout();
  return width / height;
}

function comparisonKey() {
  return mode === "feed" ? `feed-${feedFormat}` : mode;
}

function numberName(index) {
  return String(index + 1).padStart(2, "0");
}

function updateBundleButton() {
  bundle.hidden = mode !== "carousel" || entries.length < 2;
  bundle.disabled = exporting;
  bundle.textContent = exporting ? "ZIPを準備中" : preparedZip ? "ZIPを保存" : "ZIPを準備";
}

function invalidateCarousel() {
  preparedZip = null;
  carouselDesign.clearCollage();
  updateBundleButton();
}

function invalidateOutput() {
  renderId += 1;
  clearTimeout(encodeTimer);
  prepared = null;
  save.disabled = true;
  share.hidden = true;
  share.disabled = true;
}

function releaseImage(resource) {
  if (!resource) return;
  if (resource.local) URL.revokeObjectURL(resource.url);
  resource.image.removeAttribute("src");
}

function releasePhoto() {
  releaseImage(photo);
  photo = null;
}

function openImage(source) {
  const image = new Image();
  const url = source.file ? URL.createObjectURL(source.file) : source.url;
  image.src = url;
  return { image, url, local: Boolean(source.file) };
}

function updateModeUI() {
  const layout = selectedLayout();
  document.querySelector("#editor-title").textContent = presets[mode].title;
  document.querySelector("#editor-description").textContent = presets[mode].description;
  instagramOptions.hidden = mode === "original";
  postPhotos.hidden = mode !== "feed" && mode !== "carousel";
  feedFormats.hidden = mode !== "feed";
  previewFrame.style.aspectRatio = String(selectedOutputRatio());
  document.querySelector("#preview-ratio").textContent = layout.ratio;
  document.querySelector("#output-size").textContent = mode === "original"
    ? "JPEG · 寸法は写真を選んで確認"
    : `JPEG · ${layout.width} × ${layout.height} px`;
  framing.hidden = mode === "original";
  previewFrame.classList.toggle("is-story", mode === "story");
  storyOptions.hidden = mode !== "story";
  storyTitle.value = singleFraming().story.title;
  carouselControls.hidden = mode !== "carousel";
  input.multiple = mode === "carousel";
  pick.textContent = input.multiple ? "写真を追加" : "写真を選ぶ";
  pick.disabled = !context || (input.multiple && entries.length >= maxPhotos);
  sample.disabled = pick.disabled;
  startPick.disabled = pick.disabled;
  startSample.disabled = sample.disabled;
  save.textContent = mode === "carousel" ? "この写真を保存" : "JPEGを保存";
  updateBundleButton();
}

function button(label, action, disabled = false, className = "secondary") {
  const element = document.createElement("button");
  element.type = "button";
  element.className = className;
  element.textContent = label;
  element.disabled = disabled;
  element.addEventListener("click", action);
  return element;
}

function renderCarousel() {
  carouselCount.textContent = `${entries.length} / ${maxPhotos}枚 · 2枚からまとめて保存`;
  const rows = entries.map((entry, index) => {
    const row = document.createElement("li");
    const label = index === 0 ? "1枚目・表紙" : `${index + 1}枚目`;
    const select = button(label, () => {
      selectedEntry = entry;
      refreshCarousel();
      loadActive();
      carouselList.querySelector('[aria-pressed="true"]')?.focus();
    }, false, "secondary photo-choice");
    select.setAttribute("aria-pressed", String(entry === selectedEntry));

    function move(direction) {
      const next = index + direction;
      [entries[index], entries[next]] = [entries[next], entries[index]];
      invalidateCarousel();
      refreshCarousel();
      loadActive();
      carouselList.children[next]?.querySelector(".photo-choice")?.focus();
    }

    const earlier = button("前へ", () => move(-1), index === 0);
    earlier.setAttribute("aria-label", `${label}を前へ`);
    const later = button("後へ", () => move(1), index + 1 === entries.length);
    later.setAttribute("aria-label", `${label}を後へ`);
    const remove = button("削除", () => {
      entries.splice(index, 1);
      if (selectedEntry === entry) selectedEntry = entries[Math.min(index, entries.length - 1)] ?? null;
      invalidateCarousel();
      refreshCarousel();
      loadActive();
      (carouselList.querySelector('[aria-pressed="true"]') ?? pick).focus();
    });
    remove.setAttribute("aria-label", `${label}を削除`);
    row.append(select, earlier, later, remove);
    return row;
  });
  carouselList.replaceChildren(...rows);
}

function refreshCarousel() {
  renderCarousel();
  updateModeUI();
}

function syncFramingInputs() {
  const config = settings();
  framing.querySelector(`[value="${config.fit}"]`).checked = true;
  position.value = String(config.position);
  if (mode === "story") storyTitle.value = config.title;
}

function showMissionTake(source) {
  const take = source?.missionTake;
  const pair = missionPairs.get(source);
  const first = pair?.first.missionTake.preview;
  const latest = pair?.latest.missionTake.preview;
  missionReview.textContent = take?.mission.review ?? "";
  missionReview.hidden = !take;
  missionRetake.hidden = mode === "carousel" || !take;
  missionChoice.hidden = mode === "carousel" || !pair;
  missionFirstChoice.checked = Boolean(pair && source === pair.first);
  missionLatestChoice.checked = Boolean(pair && source === pair.latest);
  const visiblePair = first && latest ? pair : null;
  if (visiblePair === displayedMissionPair) return;
  displayedMissionPair = visiblePair;
  missionComparison.hidden = !visiblePair;
  for (const [image, thumbnail] of [[missionFirst, first], [missionLatest, latest]]) {
    const previous = image.getAttribute("src");
    if (previous) URL.revokeObjectURL(previous);
    if (missionComparison.hidden) image.removeAttribute("src");
    else image.src = URL.createObjectURL(thumbnail);
  }
}

async function loadActive(message = "") {
  syncEditorEntry();
  const source = activeSource();
  showMissionTake(source);
  const selection = ++requestId;
  invalidateOutput();
  releasePhoto();
  carouselDesign.refresh();
  framing.disabled = true;
  storyTitle.disabled = true;
  positionControls.hidden = true;
  canvas.hidden = true;
  emptyPreview.hidden = false;
  sourceSize.hidden = true;
  photoAdjustments.refresh(null, null);
  if (mode === "original") document.querySelector("#output-size").textContent = "JPEG · 寸法は写真を選んで確認";
  photoCoach.refresh();

  if (!source || !context) {
    showStatus(message);
    return;
  }

  showStatus("写真を読み込んでいます。");
  try {
    const resource = openImage(source);
    photo = resource;
    await resource.image.decode();
    if (selection !== requestId) return;
    if (!resource.image.naturalWidth || !resource.image.naturalHeight) throw new Error("画像サイズを取得できません");

    syncFramingInputs();
    framing.disabled = false;
    storyTitle.disabled = false;
    sourceSize.textContent = source.file
      ? `${resource.image.naturalWidth} × ${resource.image.naturalHeight} px`
      : "見本画像";
    sourceSize.hidden = false;
    emptyPreview.hidden = true;
    canvas.hidden = false;
    showStatus(message);
    render();
  } catch {
    if (selection !== requestId) return;
    releasePhoto();
    showStatus("写真を読み込めませんでした。別の写真か、JPEG形式の写真を選んでください。", true);
  }
}

function addCarousel(sources, message = "") {
  carouselStarted = true;
  const added = sources.slice(0, maxPhotos - entries.length);
  if (added.length) {
    const start = entries.length;
    for (const source of added) {
      entries.push({ source, ...defaultFraming("contain"), layout: "plain", caption: "", matchStrength: 60 });
    }
    selectedEntry = entries[start];
    invalidateCarousel();
  }
  refreshCarousel();
  const limited = added.length < sources.length ? `複数枚投稿に選べる写真は${maxPhotos}枚までです。` : "";
  return loadActive(limited || message);
}

function selectPhoto(file, message = "", { cameraJPEG = false, missionTake = null, firstMissionSource = null } = {}) {
  const source = file && { file, cameraJPEG, missionTake };
  if (source && missionTake) {
    missionFramings.set(source, defaultSingleFraming());
    if (firstMissionSource) {
      const pair = { first: firstMissionSource, latest: source };
      missionPairs.set(firstMissionSource, pair);
      missionPairs.set(source, pair);
    }
  }
  if (mode === "carousel") {
    const sources = source ? [source] : entries.length ? [secondExample] : [example, secondExample];
    return addCarousel(sources, message);
  }
  singleSource = source || example;
  standardFraming = defaultSingleFraming();
  return loadActive(message);
}

function switchOutput(next) {
  const previousSource = activeSource();
  mode = next;
  if (next === "carousel" && !carouselStarted && previousSource) {
    return addCarousel([previousSource]);
  }
  if (next !== "carousel" && !singleSource && previousSource) singleSource = previousSource;
  refreshCarousel();
  return loadActive();
}

function coverFrame(width, height, ratio, offset = 0.5) {
  const cropWidth = Math.min(width, height * ratio);
  const cropHeight = Math.min(height, width / ratio);
  return [(width - cropWidth) * offset, (height - cropHeight) * offset, cropWidth, cropHeight];
}

function drawOutput(drawing, target, image, layout, config, adjustments, options = {}) {
  if (target.width !== layout.width) target.width = layout.width;
  if (target.height !== layout.height) target.height = layout.height;
  const { width, height } = target;
  const [left, offset, frameWidth, frameHeight] = options.frame ?? [0, 0, width, height];
  const sourceWidth = image.naturalWidth;
  const sourceHeight = image.naturalHeight;
  const cover = config.fit === "cover";
  const title = config.title?.trim();
  const top = !cover && title ? 325 : 0;
  const bottom = !cover && title ? 200 : 0;

  drawing.clearRect(0, 0, width, height);
  drawing.imageSmoothingQuality = "high";
  let crop = [0, 0, sourceWidth, sourceHeight];
  let destination = [left, offset, frameWidth, frameHeight];
  if (cover) {
    crop = coverFrame(sourceWidth, sourceHeight, frameWidth / frameHeight, config.position / 100);
  } else {
    const photoArea = frameHeight - top - bottom;
    const scale = Math.min(frameWidth / sourceWidth, photoArea / sourceHeight);
    const drawWidth = sourceWidth * scale;
    const drawHeight = sourceHeight * scale;
    destination = [left + (frameWidth - drawWidth) / 2, offset + top + (photoArea - drawHeight) / 2, drawWidth, drawHeight];
  }
  photoAdjustments.draw(drawing, image, crop, destination, adjustments);
  if (options.tone) carouselDesign.apply(drawing, destination, options.tone);
  drawing.save();
  drawing.globalCompositeOperation = "destination-over";
  drawing.fillStyle = "#f4efe5";
  drawing.fillRect(0, 0, width, height);
  drawing.restore();

  if (title) {
    drawing.font = '600 58px -apple-system, "Hiragino Sans", system-ui, sans-serif';
    drawing.textAlign = "center";
    drawing.textBaseline = "middle";
    const labelWidth = Math.min(width - 128, Math.ceil(drawing.measureText(title).width) + 56);
    drawing.fillStyle = "#f4efe5";
    drawing.fillRect((width - labelWidth) / 2, 213, labelWidth, 84);
    drawing.fillStyle = "#24322d";
    drawing.fillText(title, width / 2, 255, labelWidth - 44);
  }
}

function encode(target, quality = 0.92) {
  return new Promise((resolve, reject) => {
    target.toBlob((blob) => {
      if (!blob || blob.type !== "image/jpeg") {
        reject(new Error("JPEGを準備できませんでした。"));
      } else {
        resolve(blob);
      }
    }, "image/jpeg", quality);
  });
}

function render() {
  if (!photo?.image.naturalWidth || !context) return;
  invalidateOutput();
  const revision = renderId;
  const { image } = photo;
  const layout = selectedLayout();
  const config = settings();
  const ratio = layout.width / layout.height;
  const sourceRatio = image.naturalWidth / image.naturalHeight;
  const wider = sourceRatio > ratio;
  const original = mode === "original";
  const source = activeSource();
  const adjustments = photoAdjustments.get(source);
  const preserveCameraJPEG = original && source.cameraJPEG
    && !adjustments.angle && !adjustments.brightness
    && image.naturalWidth === layout.width && image.naturalHeight === layout.height;
  if (original) {
    previewFrame.style.aspectRatio = String(ratio);
    document.querySelector("#output-size").textContent = `JPEG · ${layout.width} × ${layout.height} px`;
  }

  positionControls.hidden = config.fit !== "cover" || Math.abs(sourceRatio - ratio) < 0.0001;
  positionLabel.textContent = wider ? "枠の位置（左右）" : "枠の位置（上下）";
  positionHint.textContent = wider ? "左端から右端の間で枠を動かせます。" : "上端から下端の間で枠を動かせます。";

  if (mode === "carousel") {
    carouselDesign.drawSlide(context, canvas, image, config);
    carouselDesign.refresh();
  } else {
    drawOutput(context, canvas, image, layout, config, adjustments);
  }
  photoAdjustments.refresh(source, image);
  photoCoach.refresh();
  let name = `ai-photo-coach-${mode}.jpg`;
  if (mode === "carousel") name = `${numberName(entries.indexOf(selectedEntry))}.jpg`;
  if (mode === "feed" && feedFormat !== "3x4") name = `ai-photo-coach-feed-${feedFormat}.jpg`;
  encodeTimer = setTimeout(async () => {
    try {
      const blob = preserveCameraJPEG ? source.file : await encode(canvas, original ? 0.97 : 0.92);
      if (revision !== renderId) return;

      prepared = new File([blob], name, { type: "image/jpeg" });
      save.disabled = false;
      const shareable = Boolean(navigator.canShare?.({ files: [prepared] }));
      share.hidden = !shareable;
      share.disabled = !shareable;
      photoCoach.refresh();
    } catch {
      if (revision === renderId) showStatus("JPEGを準備できませんでした。写真を選び直してください。", true);
    }
  }, 150);
}

function downloadFile(file, name) {
  const url = URL.createObjectURL(file);
  downloads.add(url);

  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();

  setTimeout(() => {
    URL.revokeObjectURL(url);
    downloads.delete(url);
  }, 30000);
}

function changeLayout() {
  const config = settings();
  if (!config) return;
  config.fit = framing.querySelector(":checked")?.value ?? config.fit;
  config.position = position.valueAsNumber;
  if (mode === "story") config.title = storyTitle.value;
  if (mode === "carousel") invalidateCarousel();
  showStatus("");
  render();
}

function changePhotoAdjustments() {
  if (entries.some(({ source }) => source === activeSource())) invalidateCarousel();
  showStatus("");
  render();
}

async function prepareCarousel(collage = false) {
  if (exporting || entries.length < 2) return;
  if (!collage && preparedZip) {
    downloadFile(preparedZip, "ai-photo-coach-carousel.zip");
    showStatus("ZIPの保存を開始しました。");
    return;
  }
  if (collage) carouselDesign.clearCollage();

  exporting = true;
  invalidateOutput();
  requestId += 1;
  releasePhoto();
  photoAdjustments.refresh(null, null);
  const navigation = [cameraMode, practiceMode, receiptMode];
  for (const control of [modes, carouselControls, framing, pick, sample, position, ...navigation]) {
    control.disabled = true;
  }
  updateBundleButton();

  const working = document.createElement("canvas");
  const drawing = working.getContext("2d");
  const files = [];
  let completed = 0;
  let failed = false;
  try {
    const collageDrawing = collage ? carouselDesign.collageContext() : null;
    for (const entry of entries) {
      showStatus(`${completed + 1} / ${entries.length}枚目を準備しています。`);
      const resource = openImage(entry.source);
      try {
        await resource.image.decode();
        carouselDesign.drawSlide(drawing, working, resource.image, entry);
        if (collageDrawing) {
          carouselDesign.drawCollageTile(collageDrawing, working, completed);
        } else {
          const blob = await encode(working);
          files.push(new File([blob], `${numberName(completed)}.jpg`, { type: "image/jpeg" }));
        }
        completed += 1;
      } finally {
        releaseImage(resource);
      }
    }
    if (collage) carouselDesign.finishCollage(await encode(carouselDesign.collagePreview));
    else preparedZip = await createImageZip(files);
  } catch {
    failed = true;
    if (collage) carouselDesign.clearCollage();
  } finally {
    working.width = 0;
    working.height = 0;
    exporting = false;
    for (const control of [modes, carouselControls, position, ...navigation]) control.disabled = false;
    updateModeUI();
    const ready = collage ? "コラージュができました。仕上がりを確認して保存できます。" : "ZIPの準備ができました。「ZIPを保存」を押してください。";
    await loadActive(failed ? "" : ready);
    if (failed) showStatus(`${Math.min(completed + 1, entries.length)}枚目から先を準備できませんでした。写真を確認して、もう一度試してください。`, true);
  }
}

function importFiles(files) {
  if (!files.length) return;
  if (mode === "carousel") addCarousel(files.map((file) => ({ file })));
  else selectPhoto(files[0]);
}

for (const control of [pick, startPick]) control.addEventListener("click", () => input.click());
for (const control of [sample, startSample]) control.addEventListener("click", () => selectPhoto(null));

input.addEventListener("change", () => {
  const files = Array.from(input.files);
  input.value = "";
  importFiles(files);
});

const startDrop = document.querySelector("#start-drop");
startDrop.addEventListener("dragover", (event) => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = pick.disabled ? "none" : "copy";
  if (!pick.disabled) startDrop.setAttribute("data-dragging", "");
});
startDrop.addEventListener("dragleave", (event) => {
  if (!startDrop.contains(event.relatedTarget)) startDrop.removeAttribute("data-dragging");
});
startDrop.addEventListener("drop", (event) => {
  event.preventDefault();
  startDrop.removeAttribute("data-dragging");
  importFiles(Array.from(event.dataTransfer.files));
});
modes.addEventListener("change", ({ target }) => {
  if (target.name !== "feed-format") {
    const purpose = modes.querySelector('[name="purpose"]:checked').value;
    const instagramFormat = modes.querySelector('[name="instagram-format"]:checked').value;
    const postSize = modes.querySelector('[name="post-size"]:checked').value;
    const instagramOutput = instagramFormat === "story" ? "story" : postSize;
    switchOutput(purpose === "original" ? "original" : instagramOutput);
    return;
  }
  feedFormat = target.value;
  updateModeUI();
  if (photo?.image.naturalWidth && !framing.disabled) {
    showStatus("");
    syncFramingInputs();
    render();
  }
});
framing.addEventListener("change", changeLayout);
position.addEventListener("input", changeLayout);
storyTitle.addEventListener("input", changeLayout);
missionChoice.addEventListener("change", ({ target }) => {
  const pair = missionPairs.get(singleSource);
  if (!pair || mode === "carousel") return;
  singleSource = target === missionFirstChoice ? pair.first : pair.latest;
  loadActive();
});
bundle.addEventListener("click", () => prepareCarousel());

save.addEventListener("click", () => {
  if (!prepared) return;
  downloadFile(prepared, prepared.name);
  showStatus("JPEGの保存を開始しました。");
});

share.addEventListener("click", async () => {
  const file = prepared;
  if (!file) return;

  try {
    await navigator.share({ files: [file] });
  } catch (error) {
    if (file === prepared && error.name !== "AbortError") {
      showStatus("共有を開けませんでした。「JPEGを保存」を試してください。", true);
    }
  }
});

window.addEventListener("pagehide", (event) => {
  if (event.persisted) return;
  requestId += 1;
  invalidateOutput();
  releasePhoto();
  for (const url of downloads) URL.revokeObjectURL(url);
  downloads.clear();
  photoCoach.dispose();
});

updateModeUI();
photoCoach.refresh();
if (!context) document.querySelector("#start-message").textContent =
  "このブラウザでは画像を処理できません。Safariなどで開いてください。";

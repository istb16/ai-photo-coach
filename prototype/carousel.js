"use strict";

// The carousel's photos and their order, and the ZIP or collage made from all of them.
const carouselControls = document.querySelector("#carousel-controls");
const carouselList = document.querySelector("#carousel-list");
const carouselCount = document.querySelector("#carousel-count");
const bundle = document.querySelector("#bundle");

const maxPhotos = 4;
const entries = [];
let selectedEntry = null;
let carouselStarted = false;
let preparedZip = null;
let exporting = false;

function numberName(index) {
  return String(index + 1).padStart(2, "0");
}

function updateBundleButton() {
  bundle.hidden = mode !== "carousel" || entries.length < 2;
  bundle.disabled = exporting;
  bundle.textContent = exporting ? t("ZIPを準備中") : preparedZip ? t("ZIPを保存") : t("ZIPを準備");
}

function invalidateCarousel() {
  preparedZip = null;
  carouselDesign.clearCollage();
  updateBundleButton();
}

function renderCarousel() {
  carouselCount.textContent = t("{count} / {max}枚 · 2枚からまとめて保存", { count: entries.length, max: maxPhotos });
  const rows = entries.map((entry, index) => {
    const row = document.createElement("li");
    const label = index === 0 ? t("1枚目・カバー") : t("{number}枚目", { number: index + 1 });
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

    const earlier = button(t("前へ"), () => move(-1), index === 0);
    earlier.setAttribute("aria-label", t("{name}を前へ", { name: label }));
    const later = button(t("後ろへ"), () => move(1), index + 1 === entries.length);
    later.setAttribute("aria-label", t("{name}を後ろへ", { name: label }));
    const remove = button(t("削除"), () => {
      entries.splice(index, 1);
      if (selectedEntry === entry) selectedEntry = entries[Math.min(index, entries.length - 1)] ?? null;
      invalidateCarousel();
      refreshCarousel();
      loadActive();
      (carouselList.querySelector('[aria-pressed="true"]') ?? pick).focus();
    });
    remove.setAttribute("aria-label", t("{name}を削除", { name: label }));
    row.append(select, earlier, later, remove);
    return row;
  });
  carouselList.replaceChildren(...rows);
}

function refreshCarousel() {
  renderCarousel();
  updateModeUI();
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
  const limited = added.length < sources.length ? t("カルーセルに選べる写真は{max}枚までです。", { max: maxPhotos }) : "";
  return loadActive(limited || message);
}

async function prepareCarousel(collage = false) {
  if (exporting || entries.length < 2) return;
  if (!collage && preparedZip) {
    downloadFile(preparedZip);
    showStatus(t("ZIPの保存を開始しました。"));
    return;
  }
  if (collage) carouselDesign.clearCollage();

  exporting = true;
  invalidateOutput();
  requestId += 1;
  releasePhoto();
  photoAdjustments.refresh(null, null);
  const navigation = [editorBack, cameraMode, practiceMode, receiptMode];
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
      showStatus(t("{number} / {total}枚目を準備しています。", { number: completed + 1, total: entries.length }));
      const resource = openImage(entry.source);
      try {
        await resource.image.decode();
        carouselDesign.drawSlide(drawing, working, resource.image, entry);
        while (photoAdjustments.isWorking(entry.source)) {
          await photoAdjustments.nextNews();
          carouselDesign.drawSlide(drawing, working, resource.image, entry);
        }
        if (collageDrawing) {
          carouselDesign.drawCollageTile(collageDrawing, working, completed);
        } else {
          files.push(jpegFile(await encodeJPEG(working), `${numberName(completed)}.jpg`));
        }
        completed += 1;
      } finally {
        releaseImage(resource);
      }
    }
    if (collage) carouselDesign.finishCollage(await encodeJPEG(carouselDesign.collagePreview));
    else preparedZip = await createImageZip(files, "ai-photo-coach-carousel.zip");
  } catch {
    failed = true;
    if (collage) carouselDesign.clearCollage();
  } finally {
    working.width = 0;
    working.height = 0;
    exporting = false;
    for (const control of [modes, carouselControls, position, ...navigation]) control.disabled = false;
    updateModeUI();
    const ready = collage ? t("コラージュができました。仕上がりを確認して保存できます。") : t("ZIPの準備ができました。「ZIPを保存」を押してください。");
    await loadActive(failed ? "" : ready);
    if (failed) showStatus(t("{number}枚目から先を準備できませんでした。写真を確認して、もう一度試してください。", { number: Math.min(completed + 1, entries.length) }), true);
  }
}

bundle.addEventListener("click", () => prepareCarousel());

"use strict";

// The start page, and every way to bring in a photo: choosing, dropping, or the sample.
const input = document.querySelector("#photo-input");
const pick = document.querySelector("#pick");
const sample = document.querySelector("#sample");
const photoStart = document.querySelector("#photo-start");
const startPick = document.querySelector("#start-pick");
const startSample = document.querySelector("#start-sample");
const openPhotos = document.querySelector("#open-photos");
const editorBack = document.querySelector("#editor-back");
const startDrop = document.querySelector("#start-drop");
let startOpen = false;

function syncEditorEntry() {
  const hasSource = Boolean(activeSource());
  const atStart = !editorView.hidden && (!hasSource || startOpen);
  const editing = !editorView.hidden && !atStart;
  const focusMoving = atStart
    ? editorView.contains(document.activeElement)
    : photoStart.contains(document.activeElement);
  photoStart.hidden = !atStart;
  editorHeading.hidden = !editing;
  editorWorkspace.hidden = !editing;
  document.body.classList.toggle("editing", editing);
  // The camera and the editor share one set of format choices.
  if (editing !== formatTool.contains(modes)) {
    if (editing) formatTool.prepend(modes);
    else editorView.before(modes);
  }
  cameraMode.hidden = atStart;
  editMode.hidden = !hasSource && atStart;
  editMode.textContent = atStart ? t("編集に戻る") : t("写真を整える");
  if (focusMoving && !editorView.hidden) {
    document.querySelector(atStart ? "#start-title" : "#editor-title").focus({ preventScroll: true });
  }
}

function importFiles(files) {
  startOpen = false;
  if (mode === "carousel") addCarousel(files.map((file) => ({ file })));
  else selectPhoto(files[0]);
}

for (const control of [pick, startPick]) control.addEventListener("click", () => input.click());
for (const control of [sample, startSample]) {
  control.addEventListener("click", () => {
    startOpen = false;
    selectPhoto(null);
  });
}
openPhotos.addEventListener("click", () => {
  openTool("photo");
  pick.focus();
});
editorBack.addEventListener("click", () => {
  startOpen = true;
  syncEditorEntry();
  window.scrollTo(0, 0);
});

onFilesChosen(input, importFiles);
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
  if (event.dataTransfer.files.length) importFiles(Array.from(event.dataTransfer.files));
});

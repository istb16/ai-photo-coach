"use strict";

// The splash closes by itself. A tap or a key press closes it early.
const splash = document.querySelector("#splash");
function closeSplash() {
  splash.remove();
  // The browser's bars match the splash until it closes.
  document.querySelector('meta[name="theme-color"]').content = "#f6f7f6";
}
splash.addEventListener("animationend", ({ target }) => {
  // The photo and text inside have their own animations.
  if (target === splash) closeSplash();
});
splash.addEventListener("click", closeSplash);
document.addEventListener("keydown", closeSplash, { once: true });

// Switch between the editor, camera, practice and receipt views.
const editorView = document.querySelector("#editor-view");
const cameraView = document.querySelector("#camera-view");
const practiceView = document.querySelector("#practice-view");
const receiptView = document.querySelector("#receipt-view");
const editMode = document.querySelector("#edit-mode");
const cameraMode = document.querySelector("#camera-mode");
const practiceMode = document.querySelector("#practice-mode");
const receiptMode = document.querySelector("#receipt-mode");
const views = {
  editor: { section: editorView, button: editMode },
  camera: { section: cameraView, button: cameraMode },
  practice: { section: practiceView, button: practiceMode },
  receipt: { section: receiptView, button: receiptMode },
};

function showView(view, { mission = null, retaking = false, holdCamera = false } = {}) {
  startOpen = false;
  setCameraMission(mission);
  retakeCancel.hidden = !retaking;
  for (const [name, { section, button }] of Object.entries(views)) {
    section.hidden = name !== view;
    button.setAttribute("aria-pressed", String(name === view));
  }
  modes.hidden = view === "practice" || view === "receipt";
  if (view === "camera") {
    if (cameraStream) {
      // The light mission runs without detection, so match it to the mission that is active now.
      updateDetection();
      resetGuidance();
    } else {
      syncCameraFormat();
    }
  } else {
    stopCamera(undefined, holdCamera);
  }
  syncEditorEntry();
  const title = view === "editor" && !activeSource() ? "#start-title" : `#${view}-title`;
  document.querySelector(title).focus();
}

for (const [name, { button }] of Object.entries(views)) {
  button.addEventListener("click", () => {
    // Going back to the photo from the start page stays in the same view, so a locked color stays too.
    showView(name, { holdCamera: name === "editor" && !editorView.hidden });
    // A camera that kept running for its locked color continues right away.
    if (name === "camera" && heldStream) startCamera();
  });
}
document.querySelector("#start-camera").addEventListener("click", () => {
  showView("camera");
  startCamera();
});

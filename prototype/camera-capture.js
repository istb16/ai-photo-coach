"use strict";

// Taking the photo: its size, the picture itself, and what to tell the screen that opens next.
const retakeCancel = document.querySelector("#retake-cancel");
const nightPhoto = createNightPhoto(video);
const nightLongestSide = 1920;
let capturing = false;

// Settings stay closed until the photo is ready, or their sheet would cover the editor.
function setCapturing(active) {
  capturing = active;
  settingsButton.disabled = active;
  switchButton.disabled = active;
}

// Merging needs several frames in memory, so night photos have a smaller limit.
function captureDimensions(width, height) {
  const size = mode === "original" ? originalDimensions(width, height)
    : { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
  return cameraOptions.night ? limitedSize(size.width, size.height, nightLongestSide) : size;
}

function updateCaptureSize() {
  if (!cameraStream || !pictureReady || !video.videoWidth || !video.videoHeight) return;
  captureSize.hidden = false;
  if (mode !== "original") {
    captureSize.textContent = selectedLayout().ratio;
    return;
  }
  setCameraRatio(video.videoWidth / video.videoHeight);
  const size = captureDimensions(video.videoWidth, video.videoHeight);
  captureSize.textContent = `${size.width} × ${size.height} px`;
}

async function captureThumbnail(capture) {
  const thumb = document.createElement("canvas");
  Object.assign(thumb, limitedSize(capture.width, capture.height, 420));
  try {
    thumb.getContext("2d", { alpha: false }).drawImage(capture, 0, 0, thumb.width, thumb.height);
    return await encodeJPEG(thumb, 0.86);
  } catch {
    return null;
  } finally {
    thumb.width = thumb.height = 0;
  }
}

function shotNote() {
  if (cameraMission) return cameraMission.review;
  if (shownGuide) return t("構図の目安：{guide}。", { guide: shownGuide });
  return suggestionFor(shownCue, mirrored)?.after ?? shotNotes[shownCue] ?? t("残したいものが枠に入っているか確認しましょう。");
}

// What the camera was set to, for looking at the saved photo once more.
function shotContext() {
  const usesDetection = cameraOptions.detection && cameraMission?.genre !== "auto" && !["plush", "landscape"].includes(genre);
  const tilt = cameraLevel.tilt();
  return {
    // The level measures the preview, so a photo that is not mirrored leans the other way.
    genre, intent: selectedIntent(), tilt: mirrored && tilt !== null ? -tilt : tilt, mirrored, exposureChanged: cameraTools.exposureChanged(),
    findsSubjects: usesDetection, point: objectPoint, guided: true,
  };
}

function pressShutter() {
  const seconds = cameraTools.timerSeconds();
  if (cameraTools.isCounting()) {
    cameraTools.cancelCountdown();
  } else if (seconds) {
    hideCameraControls();
    cameraTools.startCountdown(seconds, takePhoto);
  } else {
    takePhoto();
  }
}

async function takePhoto() {
  if (shutter.disabled || capturing) return;
  const session = cameraSession;
  const take = mode === "carousel" ? null : {
    mission: cameraMission, note: shotNote(), cue: shownCue, help: cameraMission ? "" : shownHelp, preview: null,
    context: shotContext(), previous: retakeCancel.hidden ? null : singleSource,
  };
  // Merging takes a moment, so keep the brightness the person saw when pressing the shutter.
  const exposure = cameraTools.exposureFactor();
  setCapturing(true);
  shutter.disabled = true;
  hideCameraControls();
  const night = cameraOptions.night;
  setAdvice(night ? t("そのまま動かさないでください。") : t("撮った画像を準備しています。"));

  const capture = document.createElement("canvas");
  const crop = frameCrop();
  const size = captureDimensions(crop[2], crop[3]);
  capture.width = size.width;
  capture.height = size.height;

  let blob = null;
  try {
    const drawing = capture.getContext("2d", { alpha: false, willReadFrequently: night });
    if (night) {
      await nightPhoto.capture(drawing, crop, {
        isCurrent: () => session === cameraSession,
        onMerge: () => setAdvice(t("写真を重ねています。")),
      });
      if (session !== cameraSession) return;
    } else {
      drawing.drawImage(video, ...crop, 0, 0, capture.width, capture.height);
    }
    cameraTools.applyExposure(drawing, capture, exposure);
    blob = await encodeJPEG(capture, mode === "original" ? 0.97 : 0.94);
    if (session === cameraSession && take) take.preview = await captureThumbnail(capture);
  } catch {
    // A stopped stream may no longer provide the frame the user saw.
  } finally {
    capture.width = 0;
    capture.height = 0;
  }

  if (session !== cameraSession) return;
  if (!blob) {
    setCapturing(false);
    checkFrame();
    setAdvice(t("画像にできませんでした。映像が表示されてからもう一度押してください。"));
    // The next check would replace the reason before anyone can read it.
    problemUntil = performance.now() + 4000;
    return;
  }

  if (take?.context.findsSubjects) take.context.handover = subjectDetector.release();
  showView("editor", { holdCamera: true });
  const loading = selectPhoto(blob, take ? "" : t("撮影した写真です。枠を確認してから保存できます。"), {
    cameraJPEG: mode === "original",
    take,
  });
  shotReview.open();
  await loading;
}

retakeCancel.addEventListener("click", () => {
  showView("editor", { holdCamera: true });
  shotReview.open();
});
video.addEventListener("resize", updateCaptureSize);
window.addEventListener("resize", updateCaptureSize);
shutter.addEventListener("click", pressShutter);

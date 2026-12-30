"use strict";

// The connection to the camera, and a camera with a locked color that keeps running between photos.
const heldNotes = document.querySelectorAll(".camera-held");
const heldInHand = matchMedia("(pointer: coarse)");
const landscapeScreen = matchMedia("(orientation: landscape)");
// Counts every start and stop, so that work begun for an earlier camera can tell that it is out of date.
let cameraSession = 0;
let cameraStream = null;
let heldStream = null;
let streamIsOriginal = false;
let facing = "environment";
// False while a camera has just connected and its picture may still change its size.
let pictureReady = false;

function stopStream(stream) {
  for (const track of stream.getTracks()) track.stop();
}

function showHeldNote(message) {
  for (const note of heldNotes) {
    note.hidden = !message;
    note.querySelector("span").textContent = message;
    note.querySelector("button").hidden = !heldStream;
  }
}

function releaseHeldCamera(message = "") {
  if (heldStream) stopStream(heldStream);
  heldStream = null;
  showHeldNote(message);
}

// The held camera has the resolution of its format, so another format needs a new one.
function takeHeldStream() {
  const stream = heldStream;
  if (!stream) return null;
  if (streamIsOriginal !== (mode === "original")) {
    releaseHeldCamera();
    return null;
  }
  heldStream = null;
  showHeldNote("");
  return stream;
}

// Open the camera and show its picture. Returns false when something else has replaced this attempt.
async function connectCamera(session) {
  const stream = takeHeldStream() ?? await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: { ideal: facing },
      width: { ideal: mode === "original" ? 4032 : 1920 },
      height: { ideal: mode === "original" ? 3024 : 1080 },
      frameRate: { ideal: 24, max: 30 },
    },
  });
  if (session !== cameraSession) {
    stopStream(stream);
    return false;
  }
  cameraStream = stream;
  streamIsOriginal = mode === "original";
  for (const track of stream.getVideoTracks()) {
    track.onended = () => {
      if (stream === cameraStream) stopCamera(t("カメラとの接続が切れました。もう一度開始できます。"));
      else if (stream === heldStream) releaseHeldCamera(t("カメラが止まり、色味の固定が外れました。"));
    };
  }
  setMirrored(stream.getVideoTracks()[0].getSettings().facingMode === "user");
  hidePicture();
  video.srcObject = stream;
  await video.play();
  return session === cameraSession;
}

function hidePicture() {
  pictureReady = false;
  cameraFrame.classList.add("connecting");
}

// iPhones can deliver the first frames sideways or at another zoom. Show the picture once it stays the same.
async function showSettledPicture() {
  const session = cameraSession;
  const startedAt = performance.now();
  let changedAt = startedAt;
  let size = "";
  let zoomed = false;
  cameraTools.zoomApplied().then(() => {
    zoomed = true;
    changedAt = performance.now();
  });
  while (performance.now() - startedAt < 1500) {
    const { videoWidth, videoHeight } = video;
    const current = `${videoWidth}x${videoHeight}`;
    if (current !== size) changedAt = performance.now();
    size = current;
    const sideways = heldInHand.matches && (videoWidth > videoHeight) !== landscapeScreen.matches;
    if (videoWidth && zoomed && !sideways && performance.now() - changedAt >= 250) break;
    await new Promise((resolve) => { setTimeout(resolve, 40); });
    if (session !== cameraSession) return;
  }
  pictureReady = true;
  updateCaptureSize();
  cameraFrame.classList.remove("connecting");
  checkFrame();
}

// Offer the other camera only where the browser says which way this one faces and there is another.
async function syncCameraSwitch() {
  const stream = cameraStream;
  switchButton.querySelector("span").textContent = mirrored ? t("背面カメラに切り替える") : t("前面カメラに切り替える");
  if (!stream.getVideoTracks()[0].getSettings().facingMode) return;
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  if (stream !== cameraStream) return;
  switchButton.hidden = devices.filter(({ kind }) => kind === "videoinput").length < 2;
}

for (const note of heldNotes) {
  note.querySelector("button").addEventListener("click", () => {
    releaseHeldCamera(t("カメラが止まり、色味の固定が外れました。"));
    note.closest("[aria-labelledby]").querySelector("h1, h2").focus();
  });
}

"use strict";

// The connection to the camera, and a camera with a locked color that keeps running between photos.
const heldNotes = document.querySelectorAll(".camera-held");
const openCameraKey = "ai-photo-coach-open-camera";
// Counts every start and stop, so that work begun for an earlier camera can tell that it is out of date.
let cameraSession = 0;
let cameraStream = null;
let heldStream = null;
let streamIsOriginal = false;
let facing = "environment";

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
  video.srcObject = stream;
  await video.play();
  return session === cameraSession;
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

// The browser may drop the page while another app is open. Remember which camera to open again when it reloads.
function rememberOpenCamera() {
  try {
    sessionStorage.setItem(openCameraKey, facing);
  } catch {
    // Without storage, the camera still comes back as long as the page stays in memory.
  }
}

function takeOpenCamera() {
  try {
    const remembered = sessionStorage.getItem(openCameraKey);
    sessionStorage.removeItem(openCameraKey);
    return remembered;
  } catch {
    return null;
  }
}

for (const note of heldNotes) {
  note.querySelector("button").addEventListener("click", () => {
    releaseHeldCamera(t("カメラが止まり、色味の固定が外れました。"));
    note.closest("[aria-labelledby]").querySelector("h1, h2").focus();
  });
}

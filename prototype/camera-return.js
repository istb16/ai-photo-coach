"use strict";

// The browser may drop the page while another app is open. Remember the camera, to open it again when the page reloads.
const openCameraKey = "ai-photo-coach-open-camera";

function rememberOpenCamera(camera) {
  try {
    sessionStorage.setItem(openCameraKey, JSON.stringify(camera));
  } catch {
    // Without storage, the camera still comes back as long as the page stays in memory.
  }
}

function savedOpenCamera() {
  try {
    return JSON.parse(sessionStorage.getItem(openCameraKey));
  } catch {
    return null;
  }
}

function takeOpenCamera() {
  const camera = savedOpenCamera();
  try {
    sessionStorage.removeItem(openCameraKey);
  } catch {
    // Nothing was stored.
  }
  document.documentElement.classList.remove("returning-to-camera");
  return camera;
}

// This runs before the first paint. Keep the splash, its color and the start page out of sight until the camera screen is ready.
if (savedOpenCamera()) {
  document.documentElement.classList.add("returning-to-camera");
  document.querySelector('meta[name="theme-color"]').content = "#f6f7f6";
}

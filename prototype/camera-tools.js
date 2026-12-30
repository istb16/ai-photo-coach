"use strict";

// The optional light, color lock, zoom, self timer and brightness controls beside the shutter.
const cameraTools = (() => {
  const video = document.querySelector("#camera-video");
  const shutter = document.querySelector("#shutter");
  const countdown = document.querySelector("#camera-countdown");
  const activeTools = document.querySelector("#camera-active-tools");
  const lightTool = document.querySelector("#light-tool");
  const light = document.querySelector("#light");
  const colorLockTool = document.querySelector("#color-lock-tool");
  const colorLock = document.querySelector("#color-lock");
  const zoomTool = document.querySelector("#zoom-tool");
  const timer = document.querySelector("#timer");
  const timerValue = document.querySelector("#timer-value");
  const exposureOpen = document.querySelector("#exposure-open");
  const exposureTool = document.querySelector("#exposure-tool");
  const exposure = document.querySelector("#exposure");
  const exposureValue = document.querySelector("#exposure-value");
  const resetExposure = document.querySelector("#reset-exposure");
  const { options } = cameraSettings;
  let track = null;
  let lockedTrack = null;
  let zoom = 1;
  let zoomChanged = false;
  let zoomRequest = Promise.resolve();
  let countdownTimer = null;
  const timerSteps = [0, 3, 10];
  let timerChoice = 0;

  // Tools hide with the other controls, so name the ones that still affect the next photo.
  function syncActiveTools() {
    const seconds = timerSeconds();
    const active = [
      light.checked && t("ライト"),
      colorLock.checked && t("色味を固定"),
      !zoomTool.hidden && zoom !== 1 && `${zoom}×`,
      options.night && t("ナイトモード"),
      exposureChanged() && t("明るさ {level}", { level: exposureLabel() }),
      seconds > 0 && t("{seconds}秒", { seconds }),
    ].filter(Boolean);
    activeTools.textContent = active.join(" · ");
    activeTools.hidden = !active.length;
  }

  function supportedZoomLevels() {
    const { min, max } = track?.getCapabilities?.().zoom ?? {};
    return [0.5, 1, 2].filter((level) => level >= min && level <= max);
  }

  // New constraints replace the old ones, so keep the requested camera and resolution, the zoom, the light and the color lock.
  function applyToCamera(requested) {
    const tools = {};
    if (supportedZoomLevels().length > 1) tools.zoom = zoom;
    if (supportsLight()) tools.torch = light.checked;
    if (supportsColorLock()) tools.whiteBalanceMode = colorLock.checked ? "manual" : "continuous";
    return requested.applyConstraints({ ...requested.getConstraints(), advanced: [tools] });
  }

  function supportsLight() {
    return Boolean(track?.getCapabilities?.().torch);
  }

  async function applyLight() {
    const requested = track;
    const on = light.checked;
    syncActiveTools();
    try {
      await applyToCamera(requested);
    } catch {
      if (track !== requested || light.checked !== on) return;
      light.checked = !on;
      syncActiveTools();
    }
  }

  function syncLight() {
    const available = supportsLight();
    if (track) cameraSettings.showTool("light", available);
    lightTool.hidden = !available || !options.light;
    if (!lightTool.hidden || !light.checked) return;
    light.checked = false;
    if (track) applyLight();
  }

  function supportsColorLock() {
    const modes = track?.getCapabilities?.().whiteBalanceMode ?? [];
    return modes.includes("manual") && modes.includes("continuous");
  }

  // The camera can only keep the color it shows now, so a lock belongs to one camera stream.
  async function applyColorLock() {
    const requested = track;
    const previous = lockedTrack;
    const on = colorLock.checked;
    lockedTrack = on ? requested : null;
    syncActiveTools();
    try {
      await applyToCamera(requested);
    } catch {
      if (track !== requested || colorLock.checked !== on) return;
      lockedTrack = previous;
      colorLock.checked = !on;
      syncActiveTools();
    }
  }

  function syncColorLock() {
    const available = supportsColorLock();
    if (track) cameraSettings.showTool("colorLock", available);
    colorLockTool.hidden = !available || !options.colorLock;
    colorLock.checked = !colorLockTool.hidden && track === lockedTrack;
    // A camera may open with the lock of an earlier stream.
    if (available && !colorLock.checked && track.getSettings().whiteBalanceMode === "manual") applyColorLock();
  }

  // Get the camera ready to run behind a taken photo. Only a color lock needs that, and the light must not stay on.
  function hold() {
    if (!colorLock.checked || track.readyState !== "live") return false;
    if (light.checked) {
      light.checked = false;
      applyToCamera(track).catch(() => {});
    }
    return true;
  }

  function applyZoom(level) {
    zoomRequest = requestZoom(level);
  }

  async function requestZoom(level) {
    const requested = track;
    zoom = level;
    zoomChanged = true;
    syncActiveTools();
    try {
      await applyToCamera(requested);
    } catch {
      if (track !== requested || zoom !== level) return;
      zoom = requested.getSettings().zoom ?? 1;
      for (const option of zoomTool.querySelectorAll("input")) option.checked = Number(option.value) === zoom;
      syncActiveTools();
    }
  }

  function syncZoom() {
    const levels = supportedZoomLevels();
    const available = levels.length > 1;
    if (track) cameraSettings.showTool("zoom", available);
    zoomTool.hidden = !available || !options.zoom;
    if (!available) return;
    if (!options.zoom) {
      if (zoomChanged && zoom !== 1) applyZoom(1);
      zoom = 1;
      return;
    }
    if (!levels.includes(zoom)) zoom = 1;
    zoomTool.querySelector(".options").replaceChildren(...levels.map((level) =>
      radioOption("zoom-level", String(level), `${level}×`, level === zoom)));
    if (track.getSettings().zoom !== zoom) applyZoom(zoom);
  }

  function timerSeconds() {
    return timer.hidden ? 0 : timerChoice;
  }

  function chooseTimer(seconds) {
    timerChoice = seconds;
    timerValue.textContent = seconds ? t("{seconds}秒", { seconds }) : t("オフ");
    timer.toggleAttribute("data-active", seconds > 0);
  }

  function showExposure(open) {
    exposureOpen.setAttribute("aria-expanded", String(open));
    exposureTool.hidden = !open;
  }

  function setShutterLabel(label, counting) {
    shutter.querySelector("span").textContent = label;
    shutter.toggleAttribute("data-counting", counting);
  }

  function cancelCountdown() {
    clearTimeout(countdownTimer);
    countdownTimer = null;
    countdown.hidden = true;
    setShutterLabel(t("撮影する"), false);
  }

  function countDown(seconds, onEnd) {
    if (seconds === 0) {
      cancelCountdown();
      onEnd();
      return;
    }
    countdown.textContent = String(seconds);
    countdown.hidden = false;
    countdownTimer = setTimeout(() => countDown(seconds - 1, onEnd), 1000);
  }

  function startCountdown(seconds, onEnd) {
    setShutterLabel(t("タイマーを止める"), true);
    countDown(seconds, onEnd);
  }

  function exposureChanged() {
    return exposure.valueAsNumber !== 0;
  }

  function exposureLabel() {
    const level = exposure.valueAsNumber;
    return level ? `${level > 0 ? "+" : "−"}${Math.abs(level).toFixed(1)}` : "0";
  }

  // Safari cannot change the camera's exposure. Scale display values instead: one step is about one stop.
  function exposureFactor() {
    return 2 ** (exposure.valueAsNumber / 2.2);
  }

  function syncExposure() {
    const changed = exposureChanged();
    exposureValue.value = exposureLabel();
    exposure.setAttribute("aria-valuetext", exposureLabel());
    resetExposure.disabled = !changed;
    exposureOpen.toggleAttribute("data-active", changed);
    video.style.filter = changed ? `brightness(${exposureFactor()})` : "";
    syncActiveTools();
  }

  // Match the preview's CSS brightness() without the canvas filter, which Safari lacks.
  function applyExposure(drawing, { width, height }, factor) {
    if (factor === 1) return;
    // Color dodge divides by the inverse of the fill, and a black veil multiplies by what it leaves.
    const level = Math.round(255 * (1 - 1 / factor));
    drawing.save();
    drawing.globalCompositeOperation = factor > 1 ? "color-dodge" : "source-over";
    drawing.fillStyle = factor > 1 ? `rgb(${level}, ${level}, ${level})` : `rgba(0, 0, 0, ${1 - factor})`;
    drawing.fillRect(0, 0, width, height);
    drawing.restore();
  }

  // Match the tools to the settings and the running camera. Without a stream, every tool hides.
  function sync(stream) {
    track = stream?.getVideoTracks()[0] ?? null;
    if (!track) zoomChanged = false;
    syncLight();
    syncColorLock();
    syncZoom();
    if (!options.timer) chooseTimer(0);
    timer.hidden = !options.timer || !track;
    if (!options.exposure) exposure.value = "0";
    exposureOpen.hidden = !options.exposure || !track;
    if (exposureOpen.hidden) showExposure(false);
    syncExposure();
  }

  light.addEventListener("change", applyLight);
  colorLock.addEventListener("change", applyColorLock);
  zoomTool.addEventListener("change", ({ target }) => applyZoom(Number(target.value)));
  // One button steps through the choices, so the timer needs no row of its own.
  timer.addEventListener("click", () => {
    cancelCountdown();
    chooseTimer(timerSteps[(timerSteps.indexOf(timerChoice) + 1) % timerSteps.length]);
    syncActiveTools();
  });
  exposureOpen.addEventListener("click", () => showExposure(exposureTool.hidden));
  exposure.addEventListener("input", () => {
    syncExposure();
    // A long drag has no click until it ends, so keep the slider in place meanwhile.
    showCameraControls();
  });
  resetExposure.addEventListener("click", () => {
    exposure.value = "0";
    exposure.focus({ preventScroll: true });
    syncExposure();
  });

  return {
    sync, hold, zoomLevel: () => zoom, zoomApplied: () => zoomRequest, resetZoom: () => { zoom = 1; },
    timerSeconds, startCountdown, cancelCountdown, isCounting: () => countdownTimer !== null,
    exposureChanged, exposureFactor, applyExposure, closeExposure: () => showExposure(false),
  };
})();

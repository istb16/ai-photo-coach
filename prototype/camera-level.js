"use strict";

// The optional level: a line that stays parallel to the real horizon. It is never part of the photo.
const cameraLevel = (() => {
  const level = document.querySelector("#camera-level");
  const note = document.querySelector("#level-note");
  const usualNote = note.textContent;
  const { options } = cameraSettings;
  const radians = Math.PI / 180;
  let tilt = null;

  function explain(message) {
    if (note.textContent !== message) note.textContent = message;
  }

  // Safari asks once per launch, and only during a tap. Other browsers need no permission.
  async function allow() {
    if (!options.level || !window.DeviceOrientationEvent?.requestPermission) return;
    try {
      const permission = await DeviceOrientationEvent.requestPermission();
      explain(permission === "granted" ? usualNote
        : t("傾きの利用が許可されていません。ブラウザを開き直すと、もう一度選べます。"));
    } catch {
      // Without a tap Safari refuses to ask. The next tap on the switch or the start button asks again.
    }
  }

  function showTilt({ beta, gamma }) {
    tilt = null;
    if (beta === null || gamma === null) {
      level.hidden = true;
      explain(t("この端末では傾きを読み取れません。"));
      return;
    }
    explain(usualNote);
    // Where "up" points along the device's right and top edges.
    const right = -Math.cos(beta * radians) * Math.sin(gamma * radians);
    const top = Math.sin(beta * radians);
    // Pointing nearly straight down or up, the picture has no horizon to compare with.
    level.hidden = Math.hypot(right, top) < 0.35;
    if (level.hidden) return;
    const horizon = Math.atan2(right, top) / radians - (screen.orientation?.angle ?? window.orientation ?? 0);
    // Compare with the nearest edge, so a phone held sideways with rotation locked also works.
    const edge = Math.round(horizon / 90) * 90;
    tilt = horizon - edge;
    // Leaving takes a little more tilt than arriving, so the color does not flicker.
    const limit = level.hasAttribute("data-straight") ? 1.5 : 1;
    level.toggleAttribute("data-straight", Math.abs(tilt) < limit);
    level.style.setProperty("--edge", `${edge}deg`);
    level.style.setProperty("--tilt", `${tilt}deg`);
  }

  // Read the sensor only while the camera runs and the level is on.
  function sync(running) {
    if (running && options.level) {
      window.addEventListener("deviceorientation", showTilt);
    } else {
      window.removeEventListener("deviceorientation", showTilt);
      level.hidden = true;
      tilt = null;
    }
  }

  cameraSettings.onChange(allow);

  // Degrees from the nearest edge, or null while the level is off or there is no horizon.
  return { allow, sync, tilt: () => tilt };
})();

"use strict";

// How the picture is looked at in the editor: closer up, and beside the photo as it was before every edit. Nothing here
// changes the photo. Both pictures always show the same place at the same size.
const pictureView = (() => {
  const frame = document.querySelector(".preview-frame");
  const before = document.querySelector("#before-picture");
  const beforePane = before.closest(".picture-pane");
  const layers = frame.querySelectorAll(".picture-layer");
  const tools = document.querySelector("#picture-tools");
  const compare = document.querySelector("#compare-edits");
  const zoomIn = document.querySelector("#zoom-in");
  const zoomOut = document.querySelector("#zoom-out");
  const level = document.querySelector("#zoom-level");
  const drawing = before.getContext("2d");
  // The place of the picture in the middle of its pane, as shares of its width and height.
  const middle = { x: 0.5, y: 0.5 };
  // Where each finger or the mouse is now.
  const pointers = new Map();
  let scale = 1;
  let isComparing = false;
  // What the earlier picture shows, and the job that is drawing it.
  let drawn = null;
  let job = null;
  let isPanning = false;
  // Whether the touch that began last has moved the picture, so that it must not count as a tap as well.
  let hasMoved = false;
  let start = null;
  let lastTap = null;

  // The size of a pane and of the whole picture in it.
  function sizes() {
    const { clientWidth, clientHeight } = canvas.closest(".picture-pane");
    const ratio = canvas.width / canvas.height;
    const width = Math.min(clientWidth, clientHeight * ratio);
    return { pane: { x: clientWidth, y: clientHeight }, picture: { x: width, y: width / ratio } };
  }

  // A large photo goes up to its own pixels, and a small one a little further.
  function largestScale({ picture }) {
    return Math.max(4, canvas.width / Math.max(1, picture.x));
  }

  function draw() {
    const size = sizes();
    const { pane, picture } = size;
    if (!picture.x || !picture.y) return;
    const largest = largestScale(size);
    scale = clamp(scale, 1, largest);
    const offset = {};
    for (const axis of ["x", "y"]) {
      // A picture that is larger than its pane fills it up to the edges. A smaller one stays in the middle.
      const beside = Math.min(0.5, pane[axis] / (2 * scale * picture[axis]));
      middle[axis] = clamp(middle[axis], beside, 1 - beside);
      offset[axis] = pane[axis] / 2 - scale * ((pane[axis] - picture[axis]) / 2 + middle[axis] * picture[axis]);
    }
    const isZoomed = scale > 1;
    for (const layer of layers) layer.style.transform = isZoomed ? `translate(${offset.x}px, ${offset.y}px) scale(${scale})` : "";
    frame.toggleAttribute("data-zoomed", isZoomed);
    zoomOut.hidden = level.hidden = !isZoomed;
    showText(level, t("{scale}倍", { scale: scale.toFixed(1) }));
    zoomIn.disabled = scale >= largest;
  }

  // Keep the place under `from` there while the scale changes, and take it along to `to`. Both count from the middle of a pane.
  function zoom(next, from = { x: 0, y: 0 }, to = from) {
    const size = sizes();
    const wanted = clamp(next, 1, largestScale(size));
    for (const axis of ["x", "y"]) {
      middle[axis] += from[axis] / (scale * size.picture[axis]) - to[axis] / (wanted * size.picture[axis]);
    }
    scale = wanted;
    draw();
  }

  function reset() {
    scale = 1;
    middle.x = middle.y = 0.5;
    draw();
  }

  function fromMiddle(pane, { x, y }) {
    const bounds = pane.getBoundingClientRect();
    return { x: x - bounds.left - bounds.width / 2, y: y - bounds.top - bounds.height / 2 };
  }

  // Side by side or one above the other, whichever shows the pictures larger.
  function arrange() {
    const ratio = canvas.width / canvas.height;
    // On a wide screen the frame takes the shape of the pictures. On a phone it has the room that is left.
    const fillsScreen = getComputedStyle(frame).position === "absolute";
    const { clientWidth: width, clientHeight: height } = frame;
    const isStacked = fillsScreen ? Math.min(width, height / 2 * ratio) > Math.min(width / 2, height * ratio) : ratio > 1;
    frame.classList.toggle("is-comparing", isComparing);
    frame.classList.toggle("is-stacked", isComparing && isStacked);
    beforePane.hidden = !isComparing;
    compare.setAttribute("aria-pressed", String(isComparing));
    draw();
  }

  function forgetBefore() {
    job = drawn = null;
    // Large pictures take a lot of memory on a phone.
    before.width = before.height = 0;
  }

  // The photo before every edit, also those that later ones were stacked on, in the format and framing of now.
  async function drawBefore() {
    const source = photoLayers.first(activeSource());
    const config = settings();
    const layout = selectedLayout();
    const shown = JSON.stringify([mode, layout.width, layout.height, config.fit, config.position, config.title, config.layout, config.caption]);
    if ((job ?? drawn)?.source === source && (job ?? drawn).shown === shown) return;
    const current = { source, shown };
    job = current;
    const resource = source === activeSource() ? null : openImage(source);
    try {
      const { image } = resource ?? photo;
      if (resource) await image.decode();
      if (job !== current) return;
      // As a draft, it leaves the work alone that is kept for the edited picture.
      const unedited = { ...photoAdjustments.none, isDraft: true };
      if (mode === "carousel") carouselDesign.drawSlide(drawing, before, image, config, unedited);
      else drawOutput(drawing, before, image, layout, config, unedited);
      job = null;
      drawn = current;
    } catch {
      if (job !== current) return;
      isComparing = false;
      forgetBefore();
      arrange();
      showStatus(t("調整前の写真を表示できませんでした。もう一度「前後を比べる」を押してください。"), true);
    } finally {
      releaseImage(resource);
    }
  }

  function refresh() {
    // While another version of the photo loads, the picture stays as it is.
    if (!photo?.image.naturalWidth && !canvas.hidden) return;
    tools.hidden = canvas.hidden;
    if (canvas.hidden) {
      pointers.clear();
      scale = 1;
      middle.x = middle.y = 0.5;
      forgetBefore();
      beforePane.hidden = true;
      draw();
      return;
    }
    if (isComparing) drawBefore();
    arrange();
  }

  function closeComparison() {
    if (!isComparing) return;
    isComparing = false;
    forgetBefore();
    arrange();
  }

  // Two fingers as their middle and how far they are apart.
  function pair() {
    const [first, second] = pointers.values();
    return {
      x: (first.x + second.x) / 2, y: (first.y + second.y) / 2,
      distance: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
    };
  }

  function tapped(event, pane) {
    const isSecond = lastTap && event.timeStamp - lastTap.time < 350
      && Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 30;
    lastTap = isSecond ? null : { time: event.timeStamp, x: event.clientX, y: event.clientY };
    if (!isSecond) return;
    if (scale > 1) reset();
    else zoom(2.5, fromMiddle(pane, { x: event.clientX, y: event.clientY }), { x: 0, y: 0 });
  }

  function endTouch(event) {
    if (!pointers.delete(event.pointerId)) return;
    if (pointers.size) return;
    const { pane, isPicture } = start;
    isPanning = false;
    frame.removeAttribute("data-touched");
    // A tool that is used by tapping or painting on the picture keeps its taps.
    if (event.type === "pointerup" && !hasMoved && isPicture) tapped(event, pane);
  }

  // These run before the tools that lie on the picture, which get only what is meant for them.
  frame.addEventListener("pointerdown", (event) => {
    const pane = event.target.closest(".picture-pane");
    if (!pane || canvas.hidden || event.button) return;
    if (event.isPrimary) {
      pointers.clear();
      hasMoved = false;
      start = {
        pane, x: event.clientX, y: event.clientY,
        isPicture: event.target === canvas || event.target === before,
        isPainting: event.target.id === "mark-painter",
      };
      isPanning = false;
    } else if (pointers.size !== 1 || (start.isPainting && !markPainter.giveWay())) {
      return;
    } else {
      hasMoved = isPanning = true;
      event.stopPropagation();
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    frame.setAttribute("data-touched", "");
  }, { capture: true });
  frame.addEventListener("pointermove", (event) => {
    if (!pointers.has(event.pointerId)) return;
    const place = { x: event.clientX, y: event.clientY };
    if (pointers.size === 1 && !isPanning) {
      if (start.isPainting || scale === 1 || Math.hypot(place.x - start.x, place.y - start.y) < 6) return;
      hasMoved = isPanning = true;
      // The mouse keeps hold of the picture outside of the frame too.
      frame.setPointerCapture(event.pointerId);
    }
    event.stopPropagation();
    const isPair = pointers.size === 2;
    const from = isPair ? pair() : pointers.get(event.pointerId);
    pointers.set(event.pointerId, place);
    const to = isPair ? pair() : place;
    zoom(isPair ? scale * to.distance / from.distance : scale, fromMiddle(start.pane, from), fromMiddle(start.pane, to));
  }, { capture: true });
  for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, endTouch);
  frame.addEventListener("click", (event) => {
    if (!hasMoved || !event.detail || event.target.closest("#picture-tools")) return;
    hasMoved = false;
    event.stopPropagation();
    event.preventDefault();
  }, { capture: true });
  // Two fingers belong to the picture, also where one finger scrolls the page.
  frame.addEventListener("touchmove", (event) => {
    if (event.cancelable && (event.touches.length > 1 || scale > 1)) event.preventDefault();
  }, { passive: false });
  // Two fingers on a trackpad arrive as a wheel with the control key.
  frame.addEventListener("wheel", (event) => {
    const pane = event.target.closest(".picture-pane");
    if (!event.ctrlKey || !pane || canvas.hidden) return;
    event.preventDefault();
    zoom(scale * Math.exp(-clamp(event.deltaY, -50, 50) / 100), fromMiddle(pane, { x: event.clientX, y: event.clientY }));
  }, { passive: false });

  compare.addEventListener("click", () => {
    isComparing = !isComparing;
    if (!isComparing) forgetBefore();
    refresh();
  });
  zoomIn.addEventListener("click", () => {
    zoom(scale * 2);
    if (zoomIn.disabled) zoomOut.focus({ preventScroll: true });
  });
  zoomOut.addEventListener("click", () => {
    zoom(scale / 2);
    if (zoomOut.hidden) zoomIn.focus({ preventScroll: true });
  });
  // The arrow keys move the part that is shown while one of the buttons has the focus.
  tools.addEventListener("keydown", (event) => {
    const step = arrowSteps[event.key];
    if (!step || scale === 1) return;
    event.preventDefault();
    middle.x += step.x * 4 / scale;
    middle.y += step.y * 4 / scale;
    draw();
  });
  if (typeof ResizeObserver === "function") {
    // Arranging can change the frame again, which an observer must not do before the next frame is drawn.
    let arrangement = 0;
    new ResizeObserver(() => {
      cancelAnimationFrame(arrangement);
      arrangement = requestAnimationFrame(() => { if (!tools.hidden) arrange(); });
    }).observe(frame);
  }

  return { refresh, closeComparison };
})();

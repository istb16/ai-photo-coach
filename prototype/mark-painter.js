"use strict";

// Paint marks on the picture with a finger, the mouse or the keyboard. One tool uses it at a time.
const markPainter = (() => {
  const overlay = document.querySelector("#mark-painter");
  const drawing = overlay.getContext("2d");
  const color = "#e0302a";
  // What is painted on: `marks` is a canvas in the shape of the photo. `settings` tells the width of the brush, as a share
  // of the shorter side of the photo, and whether it takes marks away. `onPaint` runs after each stroke.
  let open = null;
  let last = null;
  let pointer = null;
  // When the stroke began, and the marks before it.
  let began = null;
  let cursor = null;

  function draw() {
    const place = open && photoDrawing.place(canvas);
    overlay.hidden = !place;
    if (!place) return;
    const scale = clearOverlay(overlay, drawing);
    const { a, b, c, d, e, f } = place.matrix;
    drawing.save();
    drawing.scale(scale, scale);
    drawing.beginPath();
    drawing.rect(...place.destination);
    drawing.clip();
    drawing.transform(a, b, c, d, e, f);
    drawing.drawImage(open.marks, 0, 0, 1, 1);
    drawing.globalCompositeOperation = "source-in";
    drawing.fillStyle = color;
    drawing.fillRect(-1, -1, 3, 3);
    drawing.restore();
    if (!cursor) return;
    const { x, y } = place.matrix.transformPoint(cursor);
    drawPickedPoint(drawing, x * scale, y * scale, Math.max(overlay.width, overlay.height) / 90);
  }

  function paint(from, to) {
    const { marks } = open;
    const { width, isErasing } = open.settings();
    const painted = marks.getContext("2d");
    painted.save();
    painted.globalCompositeOperation = isErasing ? "destination-out" : "source-over";
    painted.strokeStyle = color;
    painted.lineCap = "round";
    painted.lineWidth = Math.max(2, width * Math.min(marks.width, marks.height));
    painted.beginPath();
    painted.moveTo(from.x * marks.width, from.y * marks.height);
    // A line without a length shows its round ends only when it has one in every browser.
    painted.lineTo(to.x * marks.width + 0.01, to.y * marks.height);
    painted.stroke();
    painted.restore();
    draw();
  }

  function pointAt(event) {
    return photoDrawing.place(canvas).matrix.inverse().transformPoint(pointOnPicture(overlay, event));
  }

  function finish() {
    if (pointer === null) return;
    pointer = began = null;
    open?.onPaint();
  }

  // A second finger right after the first one means to move the picture, not to paint. Take the short stroke away again.
  // Returns false for a stroke that is well under way.
  function giveWay() {
    if (pointer === null) return true;
    if (performance.now() - began.time > 400) return false;
    const painted = open.marks.getContext("2d");
    painted.save();
    painted.globalCompositeOperation = "copy";
    painted.drawImage(began.marks, 0, 0);
    painted.restore();
    pointer = began = null;
    draw();
    return true;
  }

  overlay.addEventListener("pointerdown", (event) => {
    if (!open || !event.isPrimary || event.button || open.isLocked()) return;
    event.preventDefault();
    overlay.setPointerCapture(event.pointerId);
    pointer = event.pointerId;
    cursor = null;
    began = { time: event.timeStamp, marks: createCanvas(open.marks.width, open.marks.height) };
    began.marks.getContext("2d").drawImage(open.marks, 0, 0);
    last = pointAt(event);
    paint(last, last);
  });
  overlay.addEventListener("pointermove", (event) => {
    if (!open || event.pointerId !== pointer) return;
    // A fast finger passes several places between two events.
    const events = event.getCoalescedEvents?.() ?? [];
    for (const each of events.length ? events : [event]) {
      const point = pointAt(each);
      paint(last, point);
      last = point;
    }
  });
  overlay.addEventListener("pointerup", finish);
  overlay.addEventListener("pointercancel", finish);
  overlay.addEventListener("keydown", (event) => {
    const step = arrowSteps[event.key];
    const isPaint = event.key === "Enter" || event.key === " ";
    if (!open || (!step && !isPaint)) return;
    event.preventDefault();
    cursor = { x: clamp((cursor?.x ?? 0.5) + (step?.x ?? 0), 0, 1), y: clamp((cursor?.y ?? 0.5) + (step?.y ?? 0), 0, 1) };
    if (isPaint && !open.isLocked()) {
      paint(cursor, cursor);
      open.onPaint();
    } else draw();
  });
  overlay.addEventListener("blur", () => {
    cursor = null;
    draw();
  });

  function show(options) {
    if (open?.owner === options.owner && open.marks !== options.marks) pointer = null;
    open = options;
    overlay.setAttribute("aria-label", options.label);
    draw();
  }

  // Only the tool that shows the marks can take them away again.
  function hide(owner) {
    if (open?.owner !== owner) return;
    open = null;
    pointer = null;
    cursor = null;
    draw();
  }

  return { show, hide, giveWay };
})();

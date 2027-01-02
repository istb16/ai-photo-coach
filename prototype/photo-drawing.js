"use strict";

// Draw a photo with everything that was chosen for it, one layer over the other: the repaired copy, with less noise or more
// detail and in color, the corrected faces, the blurred background, the finished light and color, and the brightness.
const photoDrawing = (() => {
  let scaled = null;
  // The face corrections of the last finished drawing. Drafts keep the layers above the faces that belong to it.
  let settledFace = null;
  // Where the photo was last drawn on each canvas.
  const places = new WeakMap();
  // Layers above the blurred background are kept, and each outline has a number to tell whether they still fit.
  const outlineNumbers = new WeakMap();
  let outlineCount = 0;

  // Draw onto the destination in pixels of the photo, turned around the middle of it.
  function drawTurned(context, photo, [x, y, cropWidth, cropHeight], [left, top, drawWidth, drawHeight], angle, paint) {
    const width = photo.naturalWidth;
    const height = photo.naturalHeight;
    const radians = angle * Math.PI / 180;
    // Inscribe a centered rectangle with the original aspect ratio in the rotated image.
    const inset = angle ? 1 / (Math.cos(radians) + Math.abs(Math.sin(radians)) * Math.max(width / height, height / width)) : 1;
    context.save();
    context.beginPath();
    context.rect(left, top, drawWidth, drawHeight);
    context.clip();
    context.translate(left + drawWidth / 2, top + drawHeight / 2);
    context.scale(drawWidth / (cropWidth * inset), drawHeight / (cropHeight * inset));
    context.translate((width / 2 - x - cropWidth / 2) * inset, (height / 2 - y - cropHeight / 2) * inset);
    context.rotate(radians);
    context.translate(-width / 2, -height / 2);
    paint();
    context.restore();
  }

  // The photo to draw. A copy that was repaired, cleaned or colored can have another size, so places on it move along.
  function withCorrections(photo, crop, destination, adjustments) {
    const { detail, faces } = adjustments;
    const scale = destination[2] / crop[2];
    const repaired = photoRepair.repaired(photo, adjustments, scale);
    const detailed = photoDetail.picture(photo, detail, scale, repaired) ?? repaired?.picture ?? photo;
    const copy = photoRepair.toned(detailed, adjustments) ?? detailed;
    if (copy === photo) return { photo, crop, faces };
    const across = copy.naturalWidth / photo.naturalWidth;
    const down = copy.naturalHeight / photo.naturalHeight;
    const [x, y, width, height] = crop;
    return {
      photo: copy, crop: [x * across, y * down, width * across, height * down],
      faces: faces && scaledFaces(faces, copy, across, down),
    };
  }

  // The face corrections keep their work for as long as the points stay the same object.
  function scaledFaces(faces, copy, across, down) {
    if (scaled?.faces !== faces || scaled.copy !== copy) {
      scaled = { faces, copy, points: faces.map((points) => points.map(({ x, y }) => ({ x: x * across, y: y * down }))) };
    }
    return scaled.points;
  }

  function numberOf(outline) {
    if (!outlineNumbers.has(outline)) outlineNumbers.set(outline, outlineCount += 1);
    return outlineNumbers.get(outline);
  }

  function draw(context, original, originalCrop, destination, adjustments) {
    const { angle, brightness, look = "none", amount, face, background, outline, isDraft = false } = adjustments;
    const { photo, crop, faces } = withCorrections(original, originalCrop, destination, adjustments);
    if (angle) drawTurned(context, photo, crop, destination, angle, () => context.drawImage(photo, 0, 0));
    else context.drawImage(photo, ...crop, ...destination);
    drawTurned(context, photo, crop, destination, angle, () => {
      places.set(context.canvas, {
        destination, scale: destination[2] / originalCrop[2],
        matrix: context.getTransform().scale(photo.naturalWidth, photo.naturalHeight),
      });
    });
    const patches = faceRetouch.patches(photo, faces, face, destination[2] / crop[2], isDraft);
    if (!isDraft) settledFace = face;
    if (patches.length) {
      drawTurned(context, photo, crop, destination, angle, () => {
        for (const { canvas, area } of patches) context.drawImage(canvas, ...area);
      });
    }
    const frame = [crop, angle, patches.length ? settledFace : null];
    if (background && outline) {
      frame.push(numberOf(outline));
      backgroundBlur.draw(context, photo, destination, background, frame, (mask) => {
        drawTurned(mask, photo, crop, destination, angle, () => mask.drawImage(outline, 0, 0, photo.naturalWidth, photo.naturalHeight));
      });
      frame.push(background);
    }
    if (look !== "none" && amount) photoLook.draw(context, photo, destination, adjustments, frame);
    if (!brightness) return;
    // Tint the photo pixels only, keeping transparent areas, padding and captions intact.
    context.save();
    context.globalCompositeOperation = "source-atop";
    context.globalAlpha = Math.abs(brightness) / 100;
    context.fillStyle = brightness > 0 ? "#fff" : "#000";
    context.fillRect(...destination);
    context.restore();
  }

  // Let go of the work kept for the photo that was shown, as far as these adjustments no longer need it.
  function release({ face, background, look, repair, erased } = {}) {
    if (!photoRepair.changes({ repair, erased })) photoRepair.release();
    if (!look || look === "none") photoLook.release();
    if (!faceRetouch.changes(face)) faceRetouch.release();
    if (!background) backgroundBlur.release();
    if (!face) scaled = null;
  }

  // The area of the photo on a canvas, how large it is drawn, and the matrix that takes shares of the photo to pixels of the canvas.
  function place(canvas) {
    return places.get(canvas);
  }

  return { draw, release, place };
})();

"use strict";

// Encode, save and share the images made on this page.
const downloads = new Set();

function encodeJPEG(canvas, quality = 0.92) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob || blob.type !== "image/jpeg") {
        reject(new Error("The JPEG could not be prepared."));
      } else {
        resolve(blob);
      }
    }, "image/jpeg", quality);
  });
}

function jpegFile(blob, name) {
  return new File([blob], name, { type: "image/jpeg" });
}

function downloadFile(file) {
  const url = URL.createObjectURL(file);
  downloads.add(url);

  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();

  setTimeout(() => {
    URL.revokeObjectURL(url);
    downloads.delete(url);
  }, 30000);
}

function canShareFile(file) {
  return Boolean(navigator.share && navigator.canShare?.({ files: [file] }));
}

// Resolve to false only when sharing failed. Closing the share sheet, or tapping again while it is open, is not a failure.
async function shareFile(file) {
  try {
    await navigator.share({ files: [file] });
    return true;
  } catch (error) {
    return error.name === "AbortError" || error.name === "InvalidStateError";
  }
}

// iPhone and iPad downloads go to the Files app. Only the share sheet can add an image to Photos.
// iPadOS reports itself as a Mac, so touch support tells them apart.
const savesFromShareSheet = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

// Resolve to true when a download started, and to false when the share sheet handled the image.
async function saveImage(file) {
  if (savesFromShareSheet && canShareFile(file) && await shareFile(file)) return false;
  downloadFile(file);
  return true;
}

window.addEventListener("pagehide", (event) => {
  if (event.persisted) return;
  for (const url of downloads) URL.revokeObjectURL(url);
  downloads.clear();
});

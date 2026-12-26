"use strict";

// Encode, save and share the images made on this page.
const downloads = new Set();

function encodeJPEG(canvas, quality = 0.92) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob || blob.type !== "image/jpeg") {
        reject(new Error("JPEGを準備できませんでした。"));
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

// Resolve to false only when sharing failed. Closing the share sheet is not a failure.
async function shareFile(file) {
  try {
    await navigator.share({ files: [file] });
    return true;
  } catch (error) {
    return error.name === "AbortError";
  }
}

window.addEventListener("pagehide", (event) => {
  if (event.persisted) return;
  for (const url of downloads) URL.revokeObjectURL(url);
  downloads.clear();
});

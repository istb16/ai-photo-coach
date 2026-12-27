"use strict";

// Send camera frames to the detection worker, one at a time, and keep its latest candidates.
function createSubjectDetector({ video, onStatus, onUpdate }) {
  const inputSize = 416;
  const frame = document.createElement("canvas");
  frame.width = inputSize;
  frame.height = inputSize;
  const context = frame.getContext("2d", { willReadFrequently: true });
  let worker = null;
  let ready = false;
  let busy = false;
  let sentAt = -Infinity;
  let receivedAt = -Infinity;
  let requestedCrop = null;
  let currentCrop = null;
  let subjects = [];
  let faces = [];
  let timeout;

  function close() {
    clearTimeout(timeout);
    if (worker) worker.terminate();
    worker = null;
    ready = false;
    busy = false;
    sentAt = -Infinity;
    receivedAt = -Infinity;
    requestedCrop = null;
    subjects = [];
    faces = [];
  }

  function closeWith(message) {
    close();
    onStatus(message);
  }

  function receive(data) {
    clearTimeout(timeout);
    if (data.type === "ready") {
      ready = true;
      onStatus(t("人物・料理・動物などの候補を端末内で検出します。"), true);
      onUpdate();
    } else if (data.type === "result") {
      if (requestedCrop === currentCrop) {
        subjects = data.subjects;
        faces = facesOfPeople(data.faces, subjects);
        receivedAt = sentAt;
      }
      busy = false;
      onUpdate();
    } else if (data.type === "unavailable") {
      useGrid();
    }
  }

  function useGrid() {
    closeWith(t("検出を利用できません。枠を見ながら撮影できます。"));
  }

  function start() {
    if (worker) return;
    onStatus(t("検出モデルを準備中です。準備中も撮影できます。"));
    try {
      if (!context) throw new Error("Canvas unavailable");
      const started = new Worker("detector-worker.js", { type: "module" });
      worker = started;
      started.addEventListener("message", ({ data }) => {
        if (started === worker) receive(data);
      });
      started.addEventListener("error", () => {
        if (started === worker) useGrid();
      });
      timeout = setTimeout(useGrid, 45000);
      started.postMessage({ type: "init" });
    } catch {
      useGrid();
    }
  }

  // Candidates belong to one crop. Forget them when the saved area changes.
  function track(cropKey) {
    currentCrop = cropKey;
    subjects = [];
    faces = [];
    receivedAt = -Infinity;
  }

  function queue(now, crop, findsFaces) {
    if (!ready || busy || now - sentAt < 800) return;
    const scale = inputSize / Math.max(crop[2], crop[3]);
    const width = Math.round(crop[2] * scale);
    const height = Math.round(crop[3] * scale);
    const x = Math.floor((inputSize - width) / 2);
    const y = Math.floor((inputSize - height) / 2);

    context.fillStyle = "#000";
    context.fillRect(0, 0, inputSize, inputSize);
    context.drawImage(video, ...crop, x, y, width, height);
    const { data } = context.getImageData(0, 0, inputSize, inputSize);
    busy = true;
    sentAt = now;
    requestedCrop = currentCrop;
    timeout = setTimeout(() => {
      closeWith(t("検出に時間がかかっています。枠を見ながら撮影できます。"));
    }, 5000);
    const content = { x, y, width, height };
    worker.postMessage({ type: "frame", buffer: data.buffer, content, findsFaces }, [data.buffer]);
  }

  function isCurrent(now) {
    return now - receivedAt <= 2100;
  }

  function select(now, genre, intent) {
    return isCurrent(now) ? mainSubject(subjects, genre, intent) : null;
  }

  function currentFaces(now) {
    return isCurrent(now) ? faces : [];
  }

  return { start, close, track, queue, select, currentFaces, hasSubjects: () => ready && subjects.length > 0 };
}

"use strict";

const detectorInput = 416;

// Draw one [x, y, width, height] area as the square picture the detector reads, and return where it is in it.
function drawDetectorInput(context, picture, crop) {
  const scale = detectorInput / Math.max(crop[2], crop[3]);
  const width = Math.round(crop[2] * scale);
  const height = Math.round(crop[3] * scale);
  const x = Math.floor((detectorInput - width) / 2);
  const y = Math.floor((detectorInput - height) / 2);
  context.fillStyle = "#000";
  context.fillRect(0, 0, detectorInput, detectorInput);
  context.drawImage(picture, ...crop, x, y, width, height);
  return { x, y, width, height };
}

// Send camera frames to the detection worker, one at a time, and keep its latest candidates.
function createSubjectDetector({ video, onStatus, onUpdate }) {
  const frame = document.createElement("canvas");
  frame.width = detectorInput;
  frame.height = detectorInput;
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

  // Hand over the prepared worker, so a saved photo can be read without loading the model again.
  function release() {
    if (!ready) {
      close();
      return null;
    }
    const prepared = worker;
    // The worker skips new pictures until it has answered the last one.
    const idle = busy ? new Promise((resolve) => { prepared.addEventListener("message", resolve, { once: true }); }) : Promise.resolve();
    worker = null;
    close();
    return { worker: prepared, idle };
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
    const content = drawDetectorInput(context, video, crop);
    const { data } = context.getImageData(0, 0, detectorInput, detectorInput);
    busy = true;
    sentAt = now;
    requestedCrop = currentCrop;
    timeout = setTimeout(() => {
      closeWith(t("検出に時間がかかっています。枠を見ながら撮影できます。"));
    }, 5000);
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

  return { start, close, release, track, queue, select, currentFaces, hasSubjects: () => ready && subjects.length > 0 };
}

// Look for subjects in a saved photo, one area at a time. Every call can fail, for example once it is closed.
// `handover` is the worker that the camera just used, if there is one.
function createPhotoDetector(handover) {
  const frame = document.createElement("canvas");
  frame.width = frame.height = detectorInput;
  const context = frame.getContext("2d", { willReadFrequently: true });
  const worker = handover?.worker ?? new Worker("detector-worker.js", { type: "module" });
  let settle = null;

  function receive(expected) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => settle(), 45000);
      settle = (data) => {
        clearTimeout(timeout);
        settle = null;
        if (data?.type === expected) resolve(data);
        else reject(new Error("Detection unavailable"));
      };
    });
  }

  function listen() {
    worker.addEventListener("message", ({ data }) => settle?.(data));
    worker.addEventListener("error", () => settle?.());
  }

  function start() {
    if (handover) {
      handover.idle.then(() => {
        listen();
        settle?.({ type: "ready" });
      });
    } else {
      listen();
      worker.postMessage({ type: "init" });
    }
    return receive("ready");
  }

  return {
    start,
    find(picture, crop, findsFaces) {
      const content = drawDetectorInput(context, picture, crop);
      const { data } = context.getImageData(0, 0, detectorInput, detectorInput);
      worker.postMessage({ type: "frame", buffer: data.buffer, content, findsFaces, waitsForFaces: true }, [data.buffer]);
      return receive("result");
    },
    close() {
      worker.terminate();
      settle?.();
    },
  };
}

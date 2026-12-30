"use strict";

const detectorInput = 416;
const tapInput = 512;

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
  const { drawing: context } = createPixelCanvas(detectorInput, detectorInput);
  let worker = null;
  let ready = false;
  let busy = false;
  let sentAt = -Infinity;
  let receivedAt = -Infinity;
  // Each view is one crop and one chosen point. Answers about an earlier view no longer apply.
  let requestedView = null;
  let currentView = {};
  let subjects = [];
  let faces = [];
  let outline;
  // The latest comparison of a subject with its surroundings, and the subject it is about.
  let compared = null;
  let comparing = null;
  let comparedAt = -Infinity;
  let comparisonWaits = false;
  let timeout;

  function forget() {
    compared = null;
    comparisonWaits = false;
    subjects = [];
    faces = [];
    outline = undefined;
  }

  function close() {
    clearTimeout(timeout);
    if (worker) worker.terminate();
    worker = null;
    ready = false;
    busy = false;
    sentAt = -Infinity;
    receivedAt = -Infinity;
    comparedAt = -Infinity;
    requestedView = null;
    forget();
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
      if (requestedView === currentView) {
        subjects = data.subjects;
        faces = facesOfPeople(data.faces, subjects);
        outline = data.outline;
        receivedAt = sentAt;
      }
      busy = false;
      onUpdate();
    } else if (data.type === "compared") {
      // The next regular check uses it. An extra one now would confirm a suggestion too early.
      if (requestedView === currentView) {
        compared = { sides: data.sides, subject: comparing };
        // Comparing held up the next look for subjects, so the last one counts for that much longer.
        receivedAt += performance.now() - comparedAt;
      }
      busy = false;
    } else if (data.type === "unavailable") {
      useGrid();
    }
  }

  function useGrid() {
    closeWith(t("検出を利用できません。枠を見ながら撮影できます。"));
  }

  function start() {
    if (worker) return;
    close();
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

  // Call this when the saved area or the chosen point changes.
  function track() {
    currentView = {};
    forget();
    receivedAt = -Infinity;
    comparedAt = -Infinity;
  }

  // Draw the current picture and hand it to the worker.
  function send(crop, message) {
    const content = drawDetectorInput(context, video, crop);
    const { data } = context.getImageData(0, 0, detectorInput, detectorInput);
    busy = true;
    requestedView = currentView;
    timeout = setTimeout(() => {
      closeWith(t("検出に時間がかかっています。枠を見ながら撮影できます。"));
    }, 5000);
    worker.postMessage({ ...message, buffer: data.buffer, content }, [data.buffer]);
  }

  function queue(now, crop, { findsFaces, findsFood, findsPlush, outline: wanted }) {
    if (!ready || busy || now - sentAt < 800) return;
    // On a slow phone the next look is due as soon as the last one ends, so let a waiting comparison go first.
    if (comparisonWaits) {
      comparisonWaits = false;
      return;
    }
    sentAt = now;
    send(crop, { type: "frame", findsFaces, findsFood, findsPlush, outline: wanted });
  }

  // Compare both sides of the subject's outline now and then, between two looks for subjects.
  function compare(now, crop, subject) {
    if (!ready || now - comparedAt < 1600) return;
    comparisonWaits = busy;
    if (busy) return;
    comparedAt = now;
    comparing = subject;
    send(crop, { type: "compare", subject });
  }

  // Undefined until this subject has been compared, and null when this device cannot do it.
  function currentSides(now, subject) {
    const applies = compared && now - comparedAt <= 4000 && compared.subject.kind === subject.kind
      && nearbySubject(compared.subject, subject);
    return applies ? compared.sides : undefined;
  }

  function isCurrent(now) {
    return now - receivedAt <= 2100;
  }

  function select(now, genre, intent) {
    return isCurrent(now) ? withCompany(mainSubject(subjects, genre, intent), subjects) : null;
  }

  // What stands out in the picture, null when nothing does, or undefined when that is unknown.
  function currentOutline(now) {
    return isCurrent(now) ? outline : undefined;
  }

  function currentFaces(now) {
    return isCurrent(now) ? faces : [];
  }

  return { start, close, release, track, queue, compare, select, currentFaces, currentOutline, currentSides, hasSubjects: () => ready && subjects.length > 0 };
}

// Look for subjects in a saved photo, one area at a time. Every call can fail, for example once it is closed.
// `handover` is the worker that the camera just used, if there is one.
function createPhotoDetector(handover) {
  const { drawing } = createPixelCanvas(detectorInput, detectorInput);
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

  // `only` is "faces" or "tap", to leave out the model for everything else, which starts sooner.
  function start({ only } = {}) {
    if (handover) {
      handover.idle.then(() => {
        listen();
        settle?.({ type: "ready" });
      });
    } else {
      listen();
      worker.postMessage({ type: "init", only });
    }
    return receive("ready");
  }

  // Send one area of the photo with a question about it, and wait for the kind of answer it gets.
  function ask(question, picture, crop, expected) {
    const content = drawDetectorInput(drawing, picture, crop);
    const { buffer } = drawing.getImageData(0, 0, detectorInput, detectorInput).data;
    worker.postMessage({ ...question, buffer, content }, [buffer]);
    return receive(expected);
  }

  return {
    start,
    find(picture, crop, { findsFaces = false, findsFood = false, findsGuesses = false, outline = null } = {}) {
      return ask({ type: "frame", findsFaces, findsFood, findsGuesses, outline, waitsForModels: true }, picture, crop, "result");
    },
    async compare(picture, crop, subject) {
      return (await ask({ type: "compare", subject, waitsForModels: true }, picture, crop, "compared")).sides;
    },
    // How much each part of one area belongs to a subject, as a square of values. Null when that is unknown.
    async matte(picture, crop) {
      return (await ask({ type: "matte" }, picture, crop, "matte")).matte;
    },
    // The same for people only, clothes and hair included.
    async peopleMatte(picture, crop) {
      return (await ask({ type: "people" }, picture, crop, "people")).matte;
    },
    // The same for the one person or thing at a point, given as shares of the area, as a finer square.
    async matteAt(picture, crop, point) {
      const { drawing: square } = createPixelCanvas(tapInput, tapInput, "high");
      square.drawImage(picture, ...crop, 0, 0, tapInput, tapInput);
      const { buffer } = square.getImageData(0, 0, tapInput, tapInput).data;
      worker.postMessage({ type: "tap", buffer, point }, [buffer]);
      return (await receive("tap")).matte;
    },
    async findFaces(picture, crop) {
      return (await ask({ type: "faces" }, picture, crop, "faces")).faces;
    },
    // `pixels` show one upright face in a square of 256 pixels.
    findFacePoints(pixels) {
      worker.postMessage({ type: "facePoints", buffer: pixels.buffer }, [pixels.buffer]);
      return receive("facePoints");
    },
    // Above 0 when the photo looks blurred, and null when that is unclear.
    async measureBlur(luma, width, height) {
      worker.postMessage({ type: "blur", luma, width, height }, [luma.buffer]);
      return (await receive("blur")).blur;
    },
    close() {
      worker.terminate();
      settle?.();
    },
  };
}

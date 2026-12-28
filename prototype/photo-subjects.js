"use strict";

// Find the subjects of a saved photo with the detector, which may take more than one look.
const photoSubjects = (() => {
  // How long something is, compared with the longest side of the photo.
  function longestShare({ width, height }, size) {
    return Math.max(width * size.width, height * size.height) / Math.max(size.width, size.height);
  }

  // A guess is worth a closer look only where a photographer puts a small subject. Specks and things at
  // the edge are part of the view. docs/verification/photo-review.md has the measurements.
  function mayBeSubject(guess, size, genre) {
    if (!["person", "animal", "vehicle"].includes(guess.kind) || (genre !== "auto" && guess.kind !== genre)) return false;
    const share = longestShare(guess, size);
    const fromCenter = Math.max(Math.abs(guess.left + guess.width / 2 - 0.5), Math.abs(guess.top + guess.height / 2 - 0.5));
    return share >= 0.1 && share < 0.45 && fromCenter <= 0.35 && Math.min(...Object.values(edgeSpace(guess))) >= 0.01;
  }

  // Look again at the area around something small, which the detector sees larger there.
  async function lookCloser(image, size, item, finds, detector) {
    const side = Math.max(item.width * size.width, item.height * size.height) * 2.5;
    const width = Math.min(size.width, side);
    const height = Math.min(size.height, side);
    const left = clamp((item.left + item.width / 2) * size.width - width / 2, 0, size.width - width);
    const top = clamp((item.top + item.height / 2) * size.height - height / 2, 0, size.height - height);
    const area = { left: left / size.width, top: top / size.height, width: width / size.width, height: height / size.height };
    const closer = await detector.find(image, [left, top, width, height], finds);
    return {
      subject: closer.subjects.filter(({ kind }) => kind === item.kind).map((subject) => fromArea(subject, area))
        .find((subject) => nearbySubject(subject, item)),
      faces: closer.faces.map((face) => fromArea(face, area)),
    };
  }

  // Keep the uncertain guesses that a closer look confirms.
  async function confirmGuesses(image, size, guesses, genre, finds, detector) {
    const subjects = [];
    const faces = [];
    for (const guess of guesses.filter((item) => mayBeSubject(item, size, genre)).slice(0, 4)) {
      const x = guess.left + guess.width / 2;
      const y = guess.top + guess.height / 2;
      if (subjects.some(({ left, top, width, height }) => x > left && x < left + width && y > top && y < top + height)) continue;
      const closer = await lookCloser(image, size, guess, finds, detector);
      if (!closer.subject) continue;
      subjects.push(closer.subject);
      faces.push(...closer.faces);
    }
    return { subjects, faces };
  }

  // Look at the whole photo first, then closer at a small subject, or at guesses when nothing is certain.
  async function find(image, size, { genre, intent, point }, detector) {
    const findsFaces = genre === "auto" || genre === "person";
    const finds = { findsFaces, findsFood: genre === "food" };
    await detector.start();
    // An object may have no known kind. In automatic mode, what stands out may just be part of a view.
    const outline = genre === "object" ? outlineRequest(genre, point) : null;
    const found = await detector.find(image, [0, 0, size.width, size.height], { ...finds, findsGuesses: findsFaces, outline });
    let { subjects, faces } = found;
    if (found.outline) return { subjects: [...subjects, { ...found.outline, kind: "main", confidence: 1 }], faces: [] };
    const main = mainSubject(subjects, genre, intent);
    if (main && longestShare(main, size) < 0.4) {
      const closer = await lookCloser(image, size, main, finds, detector);
      const again = closer.subject;
      if (again) subjects = subjects.map((subject) => subject === main ? { ...again, confidence: Math.max(again.confidence, main.confidence) } : subject);
      if (closer.faces.length) faces = closer.faces;
    } else if (!subjects.length) {
      ({ subjects, faces } = await confirmGuesses(image, size, found.guesses, genre, finds, detector));
    }
    return { subjects, faces: facesOfPeople(faces, subjects) };
  }

  // Compare the subject with its surroundings, when a suggestion may depend on it.
  async function compare(image, size, small, { genre, intent, exposureChanged = false }, { subjects, faces }, detector) {
    const subject = mainSubject(subjects, genre, intent);
    if (!subject) return undefined;
    const pixels = samplePicture(small, wholePhoto);
    const scene = {
      genre, subject, faces: subject.kind === "person" ? faces : [], light: measureLight(pixels, sampleWidth, sampleHeight),
      comparison: measureSubject(pixels, sampleWidth, sampleHeight, subject), exposureChanged,
    };
    return needsOutline(scene) ? detector.compare(image, [0, 0, size.width, size.height], subject) : undefined;
  }

  return { find, compare };
})();

"use strict";

// Find the subjects of a saved photo with the detector, which may take more than one look.
const photoSubjects = (() => {
  // How long something is, compared with the longest side of the photo.
  function longestShare({ width, height }, size) {
    return Math.max(width * size.width, height * size.height) / Math.max(size.width, size.height);
  }

  // Whether something is where a photographer puts a small subject. Specks and things at the edge are part
  // of the view. docs/verification/photo-review.md has the measurements.
  function isPlacedAsSubject(item, size) {
    const share = longestShare(item, size);
    const fromCenter = Math.max(Math.abs(item.left + item.width / 2 - 0.5), Math.abs(item.top + item.height / 2 - 0.5));
    return share >= 0.1 && share < 0.45 && fromCenter <= 0.35 && Math.min(...Object.values(edgeSpace(item))) >= 0.01;
  }

  function mayBeSubject(guess, size, genre) {
    return ["person", "animal", "vehicle"].includes(guess.kind) && (genre === "auto" || guess.kind === genre)
      && isPlacedAsSubject(guess, size);
  }

  // Look again at the area around something small, which the detector sees larger there. `reach` is the side of
  // that area, compared with the longest side of the thing.
  async function lookCloser(image, size, item, finds, detector, reach = 2.5) {
    const side = Math.max(item.width * size.width, item.height * size.height) * reach;
    const width = Math.min(size.width, side);
    const height = Math.min(size.height, side);
    const left = clamp((item.left + item.width / 2) * size.width - width / 2, 0, size.width - width);
    const top = clamp((item.top + item.height / 2) * size.height - height / 2, 0, size.height - height);
    const area = { left: left / size.width, top: top / size.height, width: width / size.width, height: height / size.height };
    const closer = await detector.find(image, [left, top, width, height], finds);
    const [subject, guess] = [closer.subjects, closer.guesses].map((found) => found.filter(({ kind }) => kind === item.kind)
      .map((candidate) => fromArea(candidate, area)).find((candidate) => nearbySubject(candidate, item)));
    return {
      subject,
      guess,
      faces: closer.faces.map((face) => fromArea(face, area)),
    };
  }

  // Look at a guess from two distances. One look has to be certain, and the other has to agree.
  async function confirmGuess(image, size, guess, finds, detector) {
    const looks = [];
    for (const reach of [2.5, 1.6]) {
      const closer = await lookCloser(image, size, guess, { ...finds, findsGuesses: true }, detector, reach);
      if (!closer.subject && !closer.guess) return null;
      looks.push(closer);
    }
    return looks.find(({ subject }) => subject) ?? null;
  }

  // Keep the uncertain guesses that closer looks confirm.
  async function confirmGuesses(image, size, guesses, genre, finds, detector) {
    const subjects = [];
    const faces = [];
    for (const guess of guesses.filter((item) => mayBeSubject(item, size, genre)).slice(0, 4)) {
      const x = guess.left + guess.width / 2;
      const y = guess.top + guess.height / 2;
      if (subjects.some(({ left, top, width, height }) => x > left && x < left + width && y > top && y < top + height)) continue;
      const closer = await confirmGuess(image, size, guess, finds, detector);
      if (!closer) continue;
      subjects.push(closer.subject);
      faces.push(...closer.faces);
    }
    return { subjects, faces };
  }

  // Look at the whole photo first, then closer at a small subject, or at guesses when nothing is certain.
  async function findKnown(image, size, { genre, intent, point }, detector) {
    const findsFaces = genre === "auto" || genre === "person";
    const finds = { findsFaces, findsFood: genre === "food" };
    // An object, or a flower, may have no known kind.
    const outline = genre === "object" ? outlineRequest(genre, point) : genre === "auto" ? { clear: true } : null;
    const found = await detector.find(image, [0, 0, size.width, size.height], { ...finds, findsGuesses: findsFaces, outline });
    const { subjects, faces } = found;
    const outlined = found.outline && { ...found.outline, kind: "main", confidence: 1 };
    if (outlined && genre === "object") return { subjects: [...subjects, outlined], faces: [] };
    if (!subjects.length) {
      const confirmed = await confirmGuesses(image, size, found.guesses, genre, finds, detector);
      // In automatic mode, something large that stands out may just be part of a view.
      return !confirmed.subjects.length && outlined && isPlacedAsSubject(outlined, size) ? { subjects: [outlined], faces: [] } : confirmed;
    }
    const main = mainSubject(subjects, genre, intent);
    // A closer look cannot improve the frame around several things. Around several people, it can still find their faces.
    const isGroup = main && !main.people && !subjects.includes(main);
    if (!main || isGroup || longestShare(main, size) >= 0.4) return { subjects, faces };
    const closer = await lookCloser(image, size, main, finds, detector);
    const again = closer.subject && { ...closer.subject, confidence: Math.max(closer.subject.confidence, main.confidence) };
    return {
      subjects: again ? subjects.map((subject) => subject === main ? again : subject) : subjects,
      faces: closer.faces.length ? closer.faces : faces,
    };
  }

  async function find(image, size, context, detector) {
    await detector.start();
    const { subjects, faces } = await findKnown(image, size, context, detector);
    const settled = context.genre === "auto" ? settleTie(subjects) : subjects;
    return { subjects: settled, faces: facesOfPeople(faces, settled) };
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

"use strict";

// Turn face positions into framing cues for people. Only positions and brightness count, never who or how someone looks.
const eyeLine = 1 / 3;

function middleOf(first, second) {
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
}

// Animals and patterns can look like faces, so keep upright faces that belong to a detected person.
function facesOfPeople(faces, subjects) {
  const people = subjects.filter(({ kind }) => kind === "person");
  return faces.filter((face) => {
    const [rightEye, leftEye, , rightMouth, leftMouth] = face.points;
    if (middleOf(rightMouth, leftMouth).y - middleOf(rightEye, leftEye).y < face.height * 0.2) return false;
    const x = face.left + face.width / 2;
    const y = face.top + face.height / 2;
    return people.some((person) => x >= person.left && x <= person.left + person.width
      && y >= person.top && y <= person.top + person.height);
  });
}

// Much smaller faces are passers-by, not part of the group.
function mainFaces(faces) {
  const tallest = Math.max(...faces.map(({ height }) => height));
  return faces.filter(({ height }) => height >= tallest * 0.6).sort((first, second) => first.left - second.left);
}

// The side of the picture a turned face looks toward, or null when it looks at the camera.
function facingSide({ points: [rightEye, leftEye, nose], width }) {
  const turn = (nose.x - middleOf(rightEye, leftEye).x) / width;
  return Math.abs(turn) < 0.14 ? null : turn > 0 ? "right" : "left";
}

function gazeCue(face, smallest, difference) {
  const side = facingSide(face);
  if (!side) return null;
  const left = face.left;
  const right = 1 - face.left - face.width;
  const [front, behind] = side === "right" ? [right, left] : [left, right];
  if (front >= smallest || behind - front < difference) return null;
  return side === "right" ? "gazeRight" : "gazeLeft";
}

// Skin tones differ, so a face counts as dark only when it is far darker than bright surroundings.
function isFaceDark({ light }) {
  return light !== null && light.face < 70 && light.around - light.face > 75;
}

function groupCue(faces) {
  const first = faces[0];
  const last = faces.at(-1);
  // Shoulders reach about half a face past the cheek. Two people often choose a tighter picture.
  const margin = faces.length > 2 ? 0.5 : 0.15;
  if (first.left < first.width * margin || 1 - last.left - last.width < last.width * margin) return "groupEdge";
  if (faces.length < 3) return null;
  const centers = faces.map(({ left, width }) => left + width / 2);
  const gaps = centers.slice(1).map((center, index) => center - centers[index]);
  const outer = Math.max(gaps[0], gaps.at(-1));
  const others = [...gaps];
  others.splice(others.indexOf(outer), 1);
  const widest = Math.max(...faces.map(({ width }) => width));
  return outer > Math.max(...others) * 2.2 && outer > widest * 3 ? "groupGap" : null;
}

function eyeLineCue({ points: [rightEye, leftEye] }, previous) {
  const distance = middleOf(rightEye, leftEye).y - eyeLine;
  // Once asked to move, continue a little past the limit so the advice does not flicker.
  const tolerance = ["eyesLow", "eyesHigh"].includes(previous) ? 0.05 : 0.08;
  if (Math.abs(distance) <= tolerance) return "eyesSet";
  return distance > 0 ? "eyesLow" : "eyesHigh";
}

// Refine the cue from the person's outline. Without a usable face, that cue stays as it is.
function personCue(faces, { framing, subject, intent, previous, checkLight }) {
  if (!faces.length) return framing;
  const group = mainFaces(faces);
  const dark = checkLight && group.every(isFaceDark);
  if (group.length > 1) return groupCue(group) ?? (dark ? "faceDark" : framing);

  const [face] = group;
  // The detected face starts near the hairline.
  const headTop = face.top - face.height * 0.35;
  const closeUp = face.height > 0.45;
  if (framing === "fullEdge") return framing;
  if (headTop < 0 && !closeUp) return "headTight";
  if (dark) return "faceDark";

  if (intent === "full") {
    const below = subject ? 1 - subject.top - subject.height : 1;
    return framing === "guide" && headTop > 0.32 && below < headTop / 2 ? "headWide" : framing;
  }
  if (intent) {
    if (closeUp) return framing;
    if (face.height < 0.08) return "closer";
    return (intent === "gaze" && gazeCue(face, 1, 0.08)) || eyeLineCue(face, previous);
  }

  // Without a chosen composition, a portrait may leave the body cut off by the lower edge.
  const portrait = face.height >= 0.12;
  if (portrait) {
    const gaze = gazeCue(face, 0.15, 0.3);
    if (gaze) return gaze;
    if (headTop > 0.4) return "headWide";
  }
  return portrait && framing === "edge" ? "framed" : framing;
}

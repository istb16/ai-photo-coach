"use strict";

// Read framing and light from face positions, for the suggestions about people. Only positions and brightness count, never who or how someone looks.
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
  return faces.filter(({ height }) => height >= tallest * groupShare).sort((first, second) => first.left - second.left);
}

// The side of the picture a turned face looks toward, or null when it looks at the camera.
function facingSide({ points: [rightEye, leftEye, nose], width }) {
  const turn = (nose.x - middleOf(rightEye, leftEye).x) / width;
  return Math.abs(turn) < 0.14 ? null : turn > 0 ? "right" : "left";
}

// The space ahead of and behind a turned face, or null when it looks at the camera.
function gazeSpace(face) {
  const side = facingSide(face);
  if (!side) return null;
  const left = face.left;
  const right = 1 - face.left - face.width;
  return side === "right" ? { side, front: right, behind: left } : { side, front: left, behind: right };
}

// Skin tones differ, so a face counts as dark only when it is far darker than bright surroundings.
function isFaceDark({ light }) {
  return light !== null && light.face < 70 && light.around - light.face > 75;
}

// Shoulders reach about half a face past the cheek. Two people often choose a tighter picture.
function isGroupCutOff(faces) {
  const first = faces[0];
  const last = faces.at(-1);
  const margin = faces.length > 2 ? 0.5 : 0.15;
  return first.left < first.width * margin || 1 - last.left - last.width < last.width * margin;
}

// A group that reaches both sides fills the picture on purpose, or is a crowd.
function isGroupAtSide(group, limit) {
  const { left, right } = edgeSpace(group);
  return (left < limit) !== (right < limit);
}

// People who pose together face the camera from nearby. Players, a conversation or passers-by are apart for a reason.
function isPosing(faces) {
  return faces.every((face) => !facingSide(face) && face.height >= 0.08);
}

function hasGroupGap(faces) {
  const centers = faces.map(({ left, width }) => left + width / 2);
  const gaps = centers.slice(1).map((center, index) => center - centers[index]);
  const outer = Math.max(gaps[0], gaps.at(-1));
  const others = [...gaps];
  others.splice(others.indexOf(outer), 1);
  const widest = Math.max(...faces.map(({ width }) => width));
  return outer > Math.max(...others) * 2.2 && outer > widest * 3;
}

// The detected face starts near the hairline.
function headTop(face) {
  return face.top - face.height * 0.35;
}

function isCloseUp(face) {
  return face.height > 0.45;
}

// One face of a group says little about the others.
function isAlone({ subject, faces }) {
  return faces.length === 1 && !(subject?.people > 1);
}

// Large enough to be a portrait, which may leave the body cut off by the lower edge.
function isPortrait(faces) {
  return faces.length === 1 && faces[0].height >= 0.12;
}

// How far the eyes are below the upper line, for compositions that use it. Null when it does not apply.
function eyeDistance(scene) {
  const { genre, intent, faces } = scene;
  if (genre !== "person" || intent === "full" || !isAlone(scene)) return null;
  const [face] = faces;
  if (isCloseUp(face) || face.height < 0.08) return null;
  const [rightEye, leftEye] = face.points;
  return middleOf(rightEye, leftEye).y - eyeLine;
}

function eyesOnLine(scene) {
  const distance = eyeDistance(scene);
  return distance !== null && Math.abs(distance) <= 0.08;
}

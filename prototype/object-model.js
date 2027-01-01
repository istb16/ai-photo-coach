import { overlap, sharedArea } from "./boxes.js";
import { loadModel } from "./model-session.js";
import { createNameModel, namedKinds } from "./name-model.js";
import { asSubject, confirmGuesses, pickGuesses, pickToys, rateToys, strengthAt } from "./plush-finder.js";

// Find the kinds of subjects that the camera guides understand. scripts/train_object_model.py trained the model on Open
// Images, and lists what each of its classes covers.
export const modelSize = 416;
const strides = [8, 16, 32, 64];
// What the app calls each class, in the order of the model. Null means a part of the surroundings.
const classKinds = [
  "person", // person
  "food", "food", "food", "food", "food", "food", "food", // fruit, vegetable, mushroom, cake, bread, pizza, meal
  "dish", "dish", "dish", null, // bowl, plate, tableware, table
  "phone", "goods", "goods", null, // phone, tablet, laptop, computer
  "animal", "animal", "animal", "animal", "animal", "animal", // cat, dog, bird, horse, grazer, large animal
  "animal", "animal", "animal", "animal", "animal", // small animal, reptile, insect, fish, animal
  "vehicle", "vehicle", "vehicle", "vehicle", "vehicle", "vehicle", "vehicle", // car, truck, bicycle, motorcycle, train, boat, airplane
  "drink", "drink", "drink", "goods", // cup, glass, bottle, pot
  "plant", "plant", "plant", null, // flower, potted plant, plant, tree
  "plush", "plush", "goods", null, // plush, doll, toy, sculpture
  "goods", "goods", "goods", "goods", "goods", "goods", "goods", "goods", // bag, watch, clock, jewelry, glasses, shoe, hat, umbrella
  "goods", "goods", "goods", "goods", "goods", "goods", "goods", "goods", // vase, camera, headphones, instrument, book, lamp, small thing, ball
  null, null, // furniture, building
];
const classCount = classKinds.length;
// For each kind, its classes.
const kindClasses = namedKinds.map((kind) => [...classKinds.keys()].filter((id) => classKinds[id] === kind));
// The confidence each kind needs. docs/verification/detection-accuracy.md has the measurements.
const minimums = {
  person: 0.52, food: 0.52, dish: 0.58, phone: 0.52, animal: 0.49, vehicle: 0.52, drink: 0.55, plant: 0.46, plush: 0.37, goods: 0.55,
};
// How many places to look at closer, and the lowest score that is worth it.
const mostPlaces = 8;
const smallestScore = 0.06;
// The detector knows better where something is, and the closer look what it is. So both count, the detector this much.
const detectorShare = 0.6;
// A bowl or plate this large with food on it is one subject.
const smallestDish = 0.1;
const sampleCount = modelSize * modelSize;
const channels = new Float32Array(sampleCount * 3);

function normalize(ort, pixels) {
  // The model was trained on images read by OpenCV, so the channels go in as blue, green, red.
  for (let i = 0; i < sampleCount; i += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      channels[sampleCount * channel + i] = (pixels[i * 4 + 2 - channel] - 116) / 57.6;
    }
  }
  return new ort.Tensor("float32", channels, [1, 3, modelSize, modelSize]);
}

function distance(boxes, offset, stride) {
  let largest = -Infinity;
  for (let bin = 0; bin < 8; bin += 1) largest = Math.max(largest, boxes[offset + bin]);
  let mass = 0;
  let weighted = 0;
  for (let bin = 0; bin < 8; bin += 1) {
    const weight = Math.exp(boxes[offset + bin] - largest);
    mass += weight;
    weighted += weight * bin;
  }
  return stride * weighted / mass;
}

function isMostlyOn(subject, place) {
  return sharedArea(subject, place) >= subject.width * subject.height * 0.6;
}

// Show a full bowl or plate as one subject, in place of the food and tableware found on it.
function withWholeDishes(subjects) {
  const isOn = (subject, dish) => subject !== dish && isMostlyOn(subject, dish);
  const served = subjects.filter((dish) => dish.kind === "dish" && dish.width * dish.height >= smallestDish
    && subjects.some((subject) => subject.kind === "food" && isOn(subject, dish)));
  const whole = served.filter((dish) => !served.some((other) => isOn(dish, other) && !isOn(other, dish)));
  const isPart = (subject) => ["food", "dish"].includes(subject.kind) && whole.some((dish) => isOn(subject, dish));
  return subjects.filter((subject) => whole.includes(subject) || !isPart(subject))
    .map((subject) => (whole.includes(subject) ? { ...subject, kind: "food" } : subject));
}

// Each row holds the score of every class, then 8 distance bins for each side of the box.
// Rows cover the grid of every stride in turn, from the finest to the coarsest.
const rowSize = classCount + 32;
const grids = strides.map((stride) => Math.ceil(modelSize / stride));
const rowCount = grids.reduce((sum, grid) => sum + grid * grid, 0);

function readRows(output) {
  if (output.dims.at(-1) !== rowSize || output.dims.at(-2) !== rowCount) throw new Error("Unexpected detector output");
  return output.data;
}

const clip = (value) => Math.max(0, Math.min(1, value));

// The box whose bins start at `box`, as shares of the photo, or null when it is too small.
function readBox(data, box, x, y, stride, content) {
  const left = clip((x - distance(data, box, stride) - content.x) / content.width);
  const top = clip((y - distance(data, box + 8, stride) - content.y) / content.height);
  const width = clip((x + distance(data, box + 16, stride) - content.x) / content.width) - left;
  const height = clip((y + distance(data, box + 24, stride) - content.y) / content.height) - top;
  return width < 0.045 || height < 0.045 || width * height < 0.006 ? null : { left, top, width, height };
}

// Every place whose row passes `read`, which returns what to add to its box, or null to leave it out.
function findPlaces(data, content, read) {
  const places = [];
  let offset = 0;
  for (const [level, grid] of grids.entries()) {
    const stride = strides[level];
    for (let point = 0; point < grid * grid; point += 1, offset += rowSize) {
      const found = read(offset);
      if (!found) continue;
      const box = readBox(data, offset + classCount, (point % grid) * stride, Math.floor(point / grid) * stride, stride, content);
      if (box) places.push({ ...box, ...found });
    }
  }
  return places;
}

// The places that stand out most, at most one in each spot, with the score of every kind.
function decodePlaces(output, content) {
  const data = readRows(output);
  const places = findPlaces(data, content, (offset) => {
    const scores = kindClasses.map((ids) => ids.reduce((most, id) => Math.max(most, data[offset + id]), 0));
    const strength = Math.max(...scores);
    return strength > smallestScore ? { scores, strength } : null;
  });
  const picked = [];
  for (const { scores, strength, ...box } of places.sort((first, second) => second.strength - first.strength)) {
    if (!picked.some((other) => overlap(other.box, box) > 0.7)) picked.push({ box, scores });
    if (picked.length === mostPlaces) break;
  }
  return picked;
}

// Name each place by what both models say. `share` lowers the confidence each kind needs, to collect guesses for a
// closer look. With food chosen, whatever looks like food is taken for it.
function nameSubjects(places, likelihoods, { findsFood = false, share = 1 } = {}) {
  const small = 1e-4;
  const hits = [];
  for (const [index, { box, scores }] of places.entries()) {
    const confidences = scores.map((score, name) =>
      (score + small) ** detectorShare * (likelihoods[index][name] + small) ** (1 - detectorShare));
    const isSure = (name) => confidences[name] >= minimums[namedKinds[name]] * share;
    const food = namedKinds.indexOf("food");
    const name = findsFood && isSure(food) ? food : confidences.indexOf(Math.max(...confidences));
    if (isSure(name)) hits.push({ ...box, confidence: confidences[name], kind: namedKinds[name] });
  }
  const picked = [];
  for (const hit of hits.sort((first, second) => second.confidence - first.confidence)) {
    if (!picked.some((other) => overlap(other, hit) > (other.kind === hit.kind ? 0.5 : 0.6))) picked.push(hit);
  }
  return withWholeDishes(picked);
}

function decodeToys(output, content) {
  const data = readRows(output);
  return rateToys(data, findPlaces(data, content, (offset) => {
    const strength = strengthAt(data, offset);
    return strength ? { strength, offset } : null;
  }));
}

// Copy the pixels around a box and leave the rest black, as beside a narrow photo.
function withoutSurroundings(pixels, content, box) {
  const longest = Math.max(content.width, content.height);
  const side = Math.max(2.2 * Math.max(box.width * content.width, box.height * content.height), 0.3 * longest);
  const range = (start, size, share, length) => {
    const kept = Math.min(side, size);
    const from = Math.max(0, Math.min(size - kept, (share + length / 2) * size - kept / 2));
    return [Math.round(start + from), Math.round(start + from + kept)];
  };
  const [left, right] = range(content.x, content.width, box.left, box.width);
  const [top, bottom] = range(content.y, content.height, box.top, box.height);
  const result = new Uint8ClampedArray(pixels.length);
  for (let y = top; y < bottom; y += 1) {
    const row = y * modelSize;
    result.set(pixels.subarray((row + left) * 4, (row + right) * 4), (row + left) * 4);
  }
  return result;
}

export async function createObjectModel(ort) {
  const [run, rateNames] = await Promise.all([loadModel(ort, "objects.189a381e.onnx"), createNameModel(ort)]);
  const look = (pixels, read) => run(normalize(ort, pixels), ({ output }) => read(output));

  // `guesses` are less certain, and include the subjects.
  async function find(pixels, content, { findsFood, findsGuesses }) {
    const places = await look(pixels, (output) => decodePlaces(output, content));
    const likelihoods = await rateNames(pixels, modelSize, content, places.map(({ box }) => box));
    return {
      subjects: nameSubjects(places, likelihoods, { findsFood }),
      guesses: findsGuesses ? nameSubjects(places, likelihoods, { share: 0.5 }) : [],
    };
  }

  async function findToys(pixels, content) {
    const rate = (picture) => look(picture, (output) => decodeToys(output, content));
    const candidates = await rate(pixels);
    const toys = pickToys(candidates);
    if (toys.length) return toys.map(asSubject);
    const guesses = pickGuesses(candidates);
    const looks = [];
    for (const { box } of guesses) looks.push(await rate(withoutSurroundings(pixels, content, box)));
    return confirmGuesses(guesses, looks).map(asSubject);
  }

  return { find, findToys };
}

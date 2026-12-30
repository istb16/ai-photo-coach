import { overlap, sharedArea } from "./boxes.js";
import { loadModel } from "./model-session.js";
import { asSubject, confirmGuesses, pickGuesses, pickToys, rateToys, strengthAt } from "./plush-finder.js";

// Find the kinds of subjects that the camera guides understand, with NanoDet-Plus trained on COCO.
// scripts/train_subject_head.py added an output for the kinds that COCO lacks: flowers, small things, and more food.
// It also added two that check the name of what was found, by all scores of its place and by what fills its box.
export const modelSize = 416;
const strides = [8, 16, 32, 64];
const foodClasses = [46, 47, 48, 49, 50, 51, 52, 53, 54, 55];
// COCO classes the camera guides understand, with the confidence each one needs.
// docs/verification/detection-accuracy.md has the measurements.
const targetClasses = new Map([
  [[0], "person", 0.4],
  [foodClasses, "food", 0.4],
  [[45], "dish", 0.58],
  [[67], "phone", 0.52],
  [[14, 15, 16, 17, 18, 19, 20, 21, 22, 23], "animal", 0.48],
  [[1, 2, 3, 4, 5, 6, 7, 8], "vehicle", 0.48],
  [[39, 40], "drink", 0.45], // bottle, wine glass
  [[41], "drink", 0.54], // cup
  [[58], "plant", 0.39], // potted plant
  [[77], "plush", 0.45], // teddy bear
  [[28, 74], "goods", 0.42], // suitcase and other bags, clock and watch
  [[25, 63], "goods", 0.56], // umbrella, laptop
  [[75], "goods", 0.62], // vase, which glasses and bags also resemble
].flatMap(([ids, kind, minimum]) => ids.map((id) => [id, { kind, minimum }])));
// A full bowl or platter has no class of its own. The model finds its toppings one by one, and takes the whole for
// a bowl and a dining table at once, with a trace of food.
const bowlClass = 45;
const tableClass = 60;
const wholeDish = { bowlAndTable: 0.45, food: 0.04, area: 0.2, clearFood: 0.6 };
// A lunch box or a long plate of sushi often lacks that trace. Food found on it, and an outline of the same place,
// tell it from a table.
const outlinedDish = { bowlAndTable: 0.4, area: 0.1, overlap: 0.6 };
// The model has no class for flowers and many small things, and takes them for food or an animal. The other scores
// at the same place tell them apart: real food also looks a little like a bowl or a sandwich, and a flower like a
// potted plant or an umbrella.
const lookalikes = {
  food: { like: [45, 48], unlike: [58, 25, 77], minimum: 2.3 },
  animal: { like: [], unlike: [58, 25], minimum: 5.6 },
};
// The added output has a score for fruit and vegetables, flowers, small things and other food, in this order.
const addedKinds = ["food", "plant", "goods", "food"];
const addedMinimum = 0.45;
// How large the best score of another kind may be, as a share. Many flowers and shoes also look a little like food.
const largestRival = { food: 0.3, plant: 1, goods: 1 };
// COCO classes that flowers are taken for.
const flowerGuises = ["food", "animal", "goods", "drink", "dish"];
// The outputs for names and looks have a value for each of these kinds, then one for none of them.
const namedKinds = ["person", "food", "dish", "phone", "animal", "vehicle", "drink", "plant", "plush", "goods"];
const nameMinimum = 0.4;
const newNameMinimum = 0.5;
// Fruit, vegetables and mushrooms look a lot like flowers. What is at least this likely to be food is no plant.
const possibleFood = 0.2;
// Cells on each side of the two grids that the output for looks covers, one after the other.
const lookGrids = [26, 13];
const lookCount = lookGrids.reduce((sum, grid) => sum + grid * grid, 0);
const sampleCount = modelSize * modelSize;
const channels = new Float32Array(sampleCount * 3);

function normalize(ort, pixels) {
  // NanoDet was trained on images read by OpenCV, so the channels go in as blue, green, red.
  for (let i = 0; i < sampleCount; i += 1) {
    channels[i] = (pixels[i * 4 + 2] - 103.53) / 57.375;
    channels[sampleCount + i] = (pixels[i * 4 + 1] - 116.28) / 57.12;
    channels[sampleCount * 2 + i] = (pixels[i * 4] - 123.675) / 58.395;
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

// Whether the scores of the row where a hit was found, from `offset`, speak for its kind.
function isConvincing(data, { offset, kind, confidence }) {
  const rule = lookalikes[kind];
  if (!rule) return true;
  const trace = (sum, label) => sum + Math.log(data[offset + label] + 0.01);
  const evidence = 3 * Math.log(confidence) + rule.like.reduce(trace, 0) - rule.unlike.reduce(trace, 0);
  return evidence >= rule.minimum;
}

function isMostlyOn(subject, place) {
  return sharedArea(subject, place) >= subject.width * subject.height * 0.6;
}

// Show a whole dish as one subject, in place of the food and tableware found on it.
function withWholeDish(subjects, dish) {
  if (!dish) return subjects;
  const onDish = subjects.filter((subject) => isMostlyOn(subject, dish));
  const parts = onDish.filter(({ kind }) => ["food", "dish"].includes(kind));
  // A cup on its saucer, or a bag on a table, looks like a dish too.
  if (!parts.length && onDish.some(({ kind }) => kind !== "person")) return subjects;
  // One food found clearly, such as a cake, is the subject itself.
  const foods = parts.filter(({ kind }) => kind === "food");
  if (foods.length === 1 && foods[0].confidence >= wholeDish.clearFood) return subjects;
  const confidence = Math.max(dish.confidence, ...parts.map((part) => part.confidence));
  return [{ ...dish, confidence }, ...subjects.filter((subject) => !parts.includes(subject))];
}

// The outline follows the edge of a dish more closely than the detector, which only says that a dish may be there.
export function withOutlinedDish(subjects, servings, { left, top, width, height }) {
  const outline = { left, top, width, height };
  const [serving] = servings.filter((place) => overlap(place, outline) >= outlinedDish.overlap)
    .sort((first, second) => second.score - first.score);
  return serving && width * height >= outlinedDish.area
    ? withWholeDish(subjects, { ...outline, confidence: serving.confidence, kind: "food" }) : subjects;
}

// Each row holds 80 class scores, then 8 distance bins for each side of the box.
// Rows cover the grid of every stride in turn, from the finest to the coarsest.
const rowSize = 112;
const grids = strides.map((stride) => Math.ceil(modelSize / stride));
const rowCount = grids.reduce((sum, grid) => sum + grid * grid, 0);

// Rows of the added output hold its scores, then the same bins.
const addedRowSize = addedKinds.length + 32;

function readRows(output, size, count = rowCount) {
  if (output.dims.at(-1) !== size || output.dims.at(-2) !== count) throw new Error("Unexpected NanoDet output");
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

// `share` lowers the confidence each kind needs, to collect guesses for a closer look.
// With food chosen, whatever looks like food is taken for it.
// `servings` are places with food on them that may each be a whole dish, for the outline model to decide.
function decode(output, content, { findsFood = false, share = 1 } = {}) {
  const data = readRows(output, rowSize);
  const hits = [];
  const servings = [];
  let dish = null;
  let dishScore = wholeDish.bowlAndTable;
  const isTrusted = (hit) => share < 1 || (findsFood && hit.kind === "food") || isConvincing(data, hit);

  let row = 0;
  for (const [level, grid] of grids.entries()) {
    const stride = strides[level];
    for (let point = 0; point < grid * grid; point += 1, row += 1) {
      const offset = row * rowSize;
      let confidence = 0;
      let id = -1;
      for (let label = 0; label < 80; label += 1) {
        if (data[offset + label] > confidence) {
          confidence = data[offset + label];
          id = label;
        }
      }
      const target = targetClasses.get(id);
      const isHit = target && confidence >= target.minimum * share;
      const bowl = data[offset + bowlClass];
      const table = data[offset + tableClass];
      const mayBeDish = bowl + table >= dishScore && foodClasses.some((label) => data[offset + label] >= wholeDish.food);
      const mayBeServing = bowl + table >= outlinedDish.bowlAndTable;
      if (!isHit && !mayBeDish && !mayBeServing) continue;

      const box = readBox(data, offset + 80, (point % grid) * stride, Math.floor(point / grid) * stride, stride, content);
      if (!box) continue;
      if (isHit) hits.push({ ...box, offset, confidence, kind: target.kind });
      if (mayBeDish && box.width * box.height >= wholeDish.area) {
        dish = { ...box, offset, confidence: Math.max(bowl, table), kind: "food", isWholeDish: true };
        dishScore = bowl + table;
      }
      if (mayBeServing && box.width * box.height >= outlinedDish.area) {
        servings.push({ ...box, confidence: Math.max(bowl, table), score: bowl + table });
      }
    }
  }

  const picked = [];
  hits.sort((a, b) => b.confidence - a.confidence);
  for (const hit of hits) {
    if (picked.some((other) => other.kind === hit.kind && overlap(other, hit) > 0.5)) continue;
    picked.push(hit);
    if (picked.length === 12) break;
  }
  // Judge each subject only after its overlapping hits are gone, so that a weaker neighbor cannot take its place.
  const trusted = picked.filter(isTrusted);
  if (dish && !isTrusted(dish)) dish = null;
  const foods = trusted.filter(({ kind }) => kind === "food");
  return {
    subjects: withWholeDish(trusted, dish).map(({ offset, ...subject }) => ({ ...subject, row: offset / rowSize })),
    servings: dish ? [] : servings.filter((serving) => foods.some((food) => isMostlyOn(food, serving))),
  };
}

const isSamePlace = (first, second) => overlap(first, second) > 0.5;

// What the added output finds, at most one kind in each place.
function decodeAdded(output, content) {
  const data = readRows(output, addedRowSize);
  const hits = [];
  let row = 0;
  for (const [level, grid] of grids.entries()) {
    const stride = strides[level];
    for (let point = 0; point < grid * grid; point += 1, row += 1) {
      const offset = row * addedRowSize;
      const scores = addedKinds.map((_, index) => data[offset + index]);
      const confidence = Math.max(...scores);
      if (confidence < addedMinimum) continue;
      const kind = addedKinds[scores.indexOf(confidence)];
      const rival = Math.max(...scores.filter((_, index) => addedKinds[index] !== kind));
      if (rival > confidence * largestRival[kind]) continue;
      const box = readBox(data, offset + addedKinds.length, (point % grid) * stride, Math.floor(point / grid) * stride, stride, content);
      if (box) hits.push({ ...box, confidence, kind, row });
    }
  }
  const picked = [];
  for (const hit of hits.sort((first, second) => second.confidence - first.confidence)) {
    if (!picked.some((other) => isSamePlace(other, hit))) picked.push(hit);
    if (picked.length === 12) break;
  }
  return picked;
}

// COCO knows its own kinds better, except that it takes flowers for other things. With food chosen, food stays food.
function withAdded(subjects, added, findsFood) {
  const isFlower = (subject) => !findsFood && flowerGuises.includes(subject.kind)
    && added.some((hit) => hit.kind === "plant" && hit.confidence >= subject.confidence && isSamePlace(hit, subject));
  const kept = subjects.filter((subject) => !isFlower(subject));
  const isKnown = (hit) => kept.some((subject) => isSamePlace(subject, hit) && (hit.kind !== "food" || subject.kind === "food"));
  return [...kept, ...added.filter((hit) => !isKnown(hit))];
}

const withoutNotes = ({ row, isWholeDish, isRenamed, ...subject }) => subject;

// How much of each cell in a row of them lies between two places in the photo, as shares that add up to 1.
function shareCells(grid, start, end) {
  const size = modelSize / grid;
  const parts = Array.from({ length: grid }, (_, cell) =>
    Math.max(0, Math.min(end, (cell + 1) * size) - Math.max(start, cell * size)));
  return parts.map((part) => part / (end - start));
}

// What the inside of a box says for each name: the mean of its cells, added up over the grids.
function lookInside(looks, content, { left, top, width, height }) {
  const size = namedKinds.length + 1;
  const sums = new Array(size).fill(0);
  let first = 0;
  for (const grid of lookGrids) {
    const across = shareCells(grid, content.x + left * content.width, content.x + (left + width) * content.width);
    const down = shareCells(grid, content.y + top * content.height, content.y + (top + height) * content.height);
    for (const [y, tall] of down.entries()) {
      for (const [x, wide] of across.entries()) {
        const cell = (first + y * grid + x) * size;
        if (tall * wide > 0) for (let name = 0; name < size; name += 1) sums[name] += tall * wide * looks[cell + name];
      }
    }
    first += grid * grid;
  }
  return sums;
}

// How likely each name is for a subject, with that of none of them last.
function rateNames(names, looks, content, subject) {
  const sums = lookInside(looks, content, subject).map((look, name, { length }) => look + names[subject.row * length + name]);
  const largest = Math.max(...sums);
  const shares = sums.map((sum) => Math.exp(sum - largest));
  const total = shares.reduce((sum, share) => sum + share, 0);
  return shares.map((share) => share / total);
}

function checkName(kind, likelihoods) {
  const likelihood = (name) => likelihoods[namedKinds.indexOf(name)];
  const [likeliest] = [...namedKinds].sort((first, second) => likelihood(second) - likelihood(first));
  const name = likelihood(kind) >= nameMinimum ? kind : likelihood(likeliest) >= newNameMinimum ? likeliest : "main";
  return name === "plant" && likelihood("food") >= possibleFood ? "main" : name;
}

// The place is often right where the name is wrong. So a subject gets the likelier name, or none, and keeps its place.
function withCheckedNames(subjects, output, looks, content) {
  const names = readRows(output, namedKinds.length + 1);
  const cells = readRows(looks, namedKinds.length + 1, lookCount);
  const checked = subjects.map((subject) => {
    // The scores at the middle of a whole dish speak for the bowl, and its rule has already asked for food.
    if (subject.isWholeDish) return subject;
    const kind = checkName(subject.kind, rateNames(names, cells, content, subject));
    return kind === subject.kind ? subject : { ...subject, kind, isRenamed: true };
  });
  // What got another name may be part of something found under that name.
  return checked.filter((subject, index) => !subject.isRenamed
    || !checked.some((other, place) => (!other.isRenamed || place < index) && isSamePlace(other, subject)));
}

function decodeToys(output, content) {
  const data = readRows(output, rowSize);
  const places = [];
  let row = 0;
  for (const [level, grid] of grids.entries()) {
    const stride = strides[level];
    for (let point = 0; point < grid * grid; point += 1, row += 1) {
      const offset = row * rowSize;
      const strength = strengthAt(data, offset);
      if (!strength) continue;
      const box = readBox(data, offset + 80, (point % grid) * stride, Math.floor(point / grid) * stride, stride, content);
      if (box) places.push({ ...box, strength, offset });
    }
  }
  return rateToys(data, places);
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
  const run = await loadModel(ort, "nanodet-plus-416.e15efa1c.onnx");
  const look = (pixels, read) => run(normalize(ort, pixels), read);

  // `guesses` are less certain, and include the subjects.
  function find(pixels, content, { findsFood, findsGuesses }) {
    return look(pixels, ({ output, added, names, looks }) => {
      const { subjects: known, servings } = decode(output, content, { findsFood });
      const found = withAdded(known, decodeAdded(added, content), findsFood);
      // With food chosen, the person has already said what it is.
      const subjects = findsFood ? found : withCheckedNames(found, names, looks, content);
      const guesses = findsGuesses ? decode(output, content, { share: 0.5 }).subjects : [];
      return { subjects: subjects.map(withoutNotes), servings, guesses: guesses.map(withoutNotes) };
    });
  }

  async function findToys(pixels, content) {
    const rate = (picture) => look(picture, ({ output }) => decodeToys(output, content));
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

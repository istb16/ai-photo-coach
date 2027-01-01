import { overlap, sharedArea } from "./boxes.js";

// Find plush toys in the scores of the object detector. It often spreads a toy over several classes, for example a doll,
// a person and a cat, so weigh all of them.
// scripts/fit_plush_weights.py calculates the weights, and docs/verification/live-composition.md has the measurements.
const classCount = 64;
const personClass = 0;
const toyClasses = [42, 43]; // plush, doll
const animalClasses = [16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26];
const surroundings = [11, 15, 41, 62, 63]; // table, computer, tree, furniture, building
const things = Array.from({ length: classCount }, (_, id) => id).filter((id) => !surroundings.includes(id));
const smallestStrength = 0.1;
const mostCandidates = 14;
const minimum = 0.4;
// A toy next to the most certain one may be less certain, by this much on the scale of the weighted sum.
const largestGap = 2.5;
// What looks like a person often is one, so it ranks behind a toy of the same certainty that does not.
const personPenalty = 1;
// A toy inside a box adds this share of its own sum, which tells a toy in a bag from a bag.
const insideShare = 0.132;
const nothingInside = -5.22;
// When nothing is certain, the best guesses get a second look without their surroundings, such as the dish beside a
// toy. They may then be a little less certain, because few other things look like a toy twice.
const secondLook = { count: 2, longestSide: 0.6, smallestCertainty: -4, minimumCertainty: -0.7, overlap: 0.4 };
// One weight for each class, in the order of the model.
const bias = 1.63;
const weights = [
  0.20, -0.20, -0.23, -0.02, 0.18, -0.05, -0.06, -0.32, 0.01, 0.45,
  -0.11, -0.01, -0.19, 0.02, -0.01, -0.17, -0.14, 0.36, -0.19, 0.45,
  -0.94, 0.19, 0.09, 0.24, 0.13, 0.06, -0.41, -0.50, 0.21, -0.13,
  0.30, -0.22, -0.45, -0.02, 0.00, 0.17, -0.23, 0.38, 0.12, -0.26,
  0.14, 0.00, 0.38, 0.98, -0.22, 0.85, 0.08, 0.20, -0.12, 0.25,
  -0.20, 0.00, 0.01, 0.03, -0.17, -0.04, -0.39, 0.25, 0.11, -0.09,
  0.47, 0.37, -0.06, 0.11,
];

// How much something stands in this place, whatever it is.
export function strengthAt(data, offset) {
  let strongest = 0;
  for (const id of things) strongest = Math.max(strongest, data[offset + id]);
  let living = data[offset + personClass];
  for (const id of [...toyClasses, ...animalClasses]) living += data[offset + id];
  const strength = strongest + 0.5 * Math.min(living, 1);
  return strength >= smallestStrength ? strength : 0;
}

function weightedSum(data, offset) {
  let sum = bias;
  for (let id = 0; id < classCount; id += 1) {
    const score = Math.max(0.001, Math.min(0.999, data[offset + id]));
    sum += weights[id] * Math.log(score / (1 - score));
  }
  return sum;
}

function isPersonAt(data, offset) {
  for (let id = 0; id < classCount; id += 1) {
    if (data[offset + id] > data[offset + personClass]) return false;
  }
  return true;
}

const area = ({ width, height }) => width * height;

// The places that stand out most, each with how certainly it is a toy, on the scale of the weighted sum.
// `places` are boxes with their strength and the offset of their scores in `data`.
export function rateToys(data, places) {
  const candidates = [];
  for (const place of places.sort((first, second) => second.strength - first.strength)) {
    if (candidates.some(({ box }) => overlap(place, box) > 0.5)) continue;
    const { left, top, width, height, offset } = place;
    candidates.push({ box: { left, top, width, height }, sum: weightedSum(data, offset), isPerson: isPersonAt(data, offset) });
    if (candidates.length === mostCandidates) break;
  }
  return candidates.map(({ box, sum, isPerson }) => {
    const inside = candidates
      .filter((other) => area(other.box) < area(box) && sharedArea(box, other.box) >= 0.7 * area(other.box))
      .map((other) => other.sum);
    const certainty = sum + insideShare * Math.max(nothingInside, ...inside);
    return { box, certainty, isPerson, rank: certainty - (isPerson ? personPenalty : 0) };
  });
}

export function pickToys(candidates) {
  const toys = [];
  const likely = candidates
    .filter(({ certainty }) => certainty >= Math.log(minimum / (1 - minimum)))
    .sort((first, second) => second.rank - first.rank);
  const [best] = likely;
  for (const toy of likely) {
    // Next to a toy that does not look like a person, whoever looks like one is probably holding it.
    if ((toy.isPerson && !best.isPerson) || best.certainty - toy.certainty > largestGap) continue;
    const isPart = toys.some(({ box }) => sharedArea(box, toy.box) >= 0.7 * Math.min(area(box), area(toy.box)));
    if (!isPart) toys.push(toy);
  }
  return toys;
}

export function pickGuesses(candidates) {
  return candidates
    .filter(({ box, certainty }) => certainty > secondLook.smallestCertainty
      && Math.max(box.width, box.height) <= secondLook.longestSide)
    .sort((first, second) => second.certainty - first.certainty)
    .slice(0, secondLook.count);
}

// `looks` has the candidates that the second look found for each guess.
export function confirmGuesses(guesses, looks) {
  const [best] = guesses
    .flatMap(({ box }, index) => looks[index].filter((found) => overlap(found.box, box) >= secondLook.overlap))
    .sort((first, second) => second.certainty - first.certainty);
  return best?.certainty >= secondLook.minimumCertainty ? [best] : [];
}

export function asSubject({ box, certainty }) {
  return { ...box, confidence: 1 / (1 + Math.exp(-certainty)), kind: "plush" };
}

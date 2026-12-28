// Find plush toys in the scores of the object detector, which has no class for toys shaped like people.
// It spreads such a toy over several classes, for example a person, a teddy bear, a cat and a cake, so weigh all of them.
// scripts/fit_plush_weights.py calculates the weights, and docs/verification/live-composition.md has the measurements.
const classCount = 80;
const personClass = 0;
const teddyClass = 77;
const animalClasses = [14, 15, 16, 17, 18, 19, 20, 21, 22, 23];
// Bench, chair, couch, bed, dining table, toilet, TV, oven, sink and refrigerator surround a subject.
const surroundings = [13, 56, 57, 59, 60, 61, 62, 69, 71, 72];
const things = Array.from({ length: classCount }, (_, id) => id).filter((id) => !surroundings.includes(id));
const smallestStrength = 0.1;
const mostCandidates = 14;
const minimum = 0.3;
// A toy next to the most certain one may be less certain, by this much on the scale of the weighted sum.
const largestGap = 2.5;
// What looks like a person often is one, so it ranks behind a toy of the same certainty that does not.
const personPenalty = 1;
// One weight for each class, in the order of COCO.
const bias = 1.75;
const weights = [
  0.52, -0.16, 0.07, 0.05, 0.30, -0.13, -0.04, -0.28, 0.28, -0.26,
  0.32, -0.23, 0.24, -0.41, 0.10, 0.19, 0.21, -0.14, -0.49, -0.38,
  0.39, -0.05, 0.49, -0.47, -0.14, -0.36, -0.26, 0.18, -0.25, 0.24,
  0.09, -0.12, -0.22, -0.17, 0.26, -0.03, 0.25, 0.01, 0.16, -0.34,
  0.21, -0.29, 0.14, -0.16, 0.06, -0.18, -0.14, -0.16, 0.15, -0.01,
  -0.01, 0.18, 0.21, -0.18, -0.07, 0.73, -0.13, 0.21, -0.02, 0.49,
  0.04, 0.36, 0.19, 0.15, -0.13, -0.19, -0.34, -0.06, 0.04, -0.23,
  0.25, -0.32, 0.14, -0.31, 0.19, 0.18, 0.54, 0.85, 0.04, -0.35,
];

// How much something stands in this place, whatever it is.
export function strengthAt(data, offset) {
  let strongest = 0;
  for (const id of things) strongest = Math.max(strongest, data[offset + id]);
  let living = data[offset + personClass] + data[offset + teddyClass];
  for (const id of animalClasses) living += data[offset + id];
  const strength = strongest + 0.5 * Math.min(living, 1);
  return strength >= smallestStrength ? strength : 0;
}

function certaintyAt(data, offset) {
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

// `places` are boxes with their strength and the offset of their scores in `data`. `sharedArea` measures two boxes.
export function findPlush(data, places, sharedArea) {
  const area = ({ width, height }) => width * height;
  const candidates = [];
  for (const place of places.sort((first, second) => second.strength - first.strength)) {
    const isRepeated = candidates.some((other) => {
      const shared = sharedArea(place, other);
      return shared > 0.5 * (area(place) + area(other) - shared);
    });
    if (isRepeated) continue;
    candidates.push(place);
    if (candidates.length === mostCandidates) break;
  }

  const toys = [];
  const likely = candidates
    .map(({ offset, left, top, width, height }) => {
      const certainty = certaintyAt(data, offset);
      const isPerson = isPersonAt(data, offset);
      return { box: { left, top, width, height }, certainty, isPerson, rank: certainty - (isPerson ? personPenalty : 0) };
    })
    .filter(({ certainty }) => certainty >= Math.log(minimum / (1 - minimum)))
    .sort((first, second) => second.rank - first.rank);
  const [best] = likely;
  for (const toy of likely) {
    // Next to a toy that does not look like a person, whoever looks like one is probably holding it.
    if ((toy.isPerson && !best.isPerson) || best.certainty - toy.certainty > largestGap) continue;
    const isPart = toys.some(({ box }) => sharedArea(box, toy.box) >= 0.7 * Math.min(area(box), area(toy.box)));
    if (!isPart) toys.push(toy);
  }
  return toys.map(({ box, certainty }) => ({ ...box, confidence: 1 / (1 + Math.exp(-certainty)), kind: "plush" }));
}

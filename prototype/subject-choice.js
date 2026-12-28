"use strict";

// Choose the main subject among what was detected, and follow it from one look to the next.

function nearbySubject(first, second) {
  if (!first || !second) return first === second;
  return Math.abs(first.left - second.left) < 0.12
    && Math.abs(first.top - second.top) < 0.12
    && Math.abs(first.width - second.width) < 0.15
    && Math.abs(first.height - second.height) < 0.15;
}

// Average nearby positions over a few checks, so a jittering frame does not flip the advice.
function steadySubject(previous, subject) {
  if (!previous || !subject || previous.kind !== subject.kind || !nearbySubject(previous, subject)) return subject;
  const steady = { ...subject };
  for (const side of ["left", "top", "width", "height"]) steady[side] = (previous[side] + subject[side]) / 2;
  return steady;
}

// Detected kinds that count as an object to photograph.
const objectKinds = ["phone", "goods", "drink", "plant"];

// Which outline to look for: the chosen subject, or whatever stands out when no known kind is found.
// Whatever stands out in a picture without a plush toy is something else, so that one needs a tap.
function outlineRequest(genre, point) {
  if (point) return { point };
  if (genre === "object") return { besides: objectKinds };
  return genre === "auto" ? { clear: true } : null;
}

// Someone at least this tall compared with the tallest person, or face, belongs to the group.
const groupShare = 0.6;

// Someone, or an animal, at least this tall compared with the main person may be meant to stay in the picture.
const companyShare = 0.35;

// Someone cut off by the side of the picture, with less than half the width of the largest person inside it,
// only happens to be there.
function isBystander(person, main) {
  const { left, right } = edgeSpace(person);
  return Math.min(left, right) < 0.02 && person.width < main.width / 2;
}

function withoutBystanders(subjects) {
  const inside = subjects.filter((subject) => {
    const { left, right } = edgeSpace(subject);
    return subject.kind === "person" && Math.min(left, right) >= 0.02;
  });
  if (!inside.length) return subjects;
  const main = inside.reduce((largest, person) =>
    person.width * person.height > largest.width * largest.height ? person : largest);
  return subjects.filter((subject) => subject.kind !== "person" || !isBystander(subject, main));
}

function frameAround(group) {
  const left = Math.min(...group.map((subject) => subject.left));
  const top = Math.min(...group.map((subject) => subject.top));
  return {
    confidence: Math.max(...group.map(({ confidence }) => confidence)),
    left,
    top,
    width: Math.max(...group.map((subject) => subject.left + subject.width)) - left,
    height: Math.max(...group.map((subject) => subject.top + subject.height)) - top,
  };
}

// People of about the same size are photographed together, so one frame around all of them is the subject.
// Much smaller people are passers-by.
function groupPeople(detected) {
  const subjects = withoutBystanders(detected);
  const people = subjects.filter(({ kind }) => kind === "person");
  const tallest = Math.max(...people.map(({ height }) => height));
  const group = people.filter(({ height }) => height >= tallest * groupShare);
  if (group.length < 2) return subjects;
  const everyone = { ...frameAround(group), kind: "person", people: group.length };
  return [everyone, ...subjects.filter(({ kind }) => kind !== "person")];
}

// Note on which sides of the main person others are left. Turning away from them would push them out of the picture.
function withCompany(main, detected) {
  if (main?.kind !== "person") return main;
  const right = main.left + main.width;
  const bottom = main.top + main.height;
  const others = withoutBystanders(detected)
    .filter(({ kind, height }) => ["person", "animal"].includes(kind) && height >= main.height * companyShare)
    .map(({ left, top, width, height }) => ({ x: left + width / 2, y: top + height / 2 }));
  return {
    ...main,
    company: {
      left: others.some(({ x }) => x < main.left),
      right: others.some(({ x }) => x > right),
      above: others.some(({ y }) => y < main.top),
      below: others.some(({ y }) => y > bottom),
    },
  };
}

// Toys photographed together get one frame.
function plushSubject(subjects) {
  const toys = subjects.filter(({ kind }) => kind === "plush");
  if (!toys.length) return null;
  const tallest = Math.max(...toys.map(({ height }) => height));
  return { ...frameAround(toys.filter(({ height }) => height >= tallest * groupShare)), kind: "plush" };
}

// Pick one detected candidate, or one group of people, for the chosen genre. None when two are equally likely.
function mainSubject(subjects, genre, intent) {
  if (genre === "plush") return plushSubject(subjects);
  let relevant = groupPeople(subjects).filter(({ kind }) => genre === "auto" || ({
    person: kind === "person",
    food: ["food", "dish", "drink"].includes(kind),
    object: [...objectKinds, "main"].includes(kind),
  })[genre]);
  // With food chosen, a drink is the subject only when there is no food or dish.
  const meal = genre === "food" ? relevant.filter(({ kind }) => kind !== "drink") : [];
  if (meal.length) relevant = meal;
  const food = relevant.filter(({ kind }) => kind === "food");
  const matchingDishes = genre === "food" && intent === "plate" ? relevant.filter((dish) =>
    dish.kind === "dish" && food.some((candidate) => {
      const x = candidate.left + candidate.width / 2;
      const y = candidate.top + candidate.height / 2;
      return x >= dish.left && x <= dish.left + dish.width && y >= dish.top && y <= dish.top + dish.height;
    })) : [];
  const candidates = matchingDishes.length ? matchingDishes
    : food.length ? relevant.filter(({ kind }) => kind !== "dish") : relevant;
  const ranked = candidates
    .map((candidate) => ({
      candidate,
      rank: candidate.confidence + 0.28 * Math.sqrt(candidate.width * candidate.height)
        - 0.14 * Math.abs(candidate.left + candidate.width / 2 - 0.5),
    }))
    .sort((first, second) => second.rank - first.rank);
  const [first, second] = ranked;
  return first && (!second || first.rank - second.rank >= 0.09) ? first.candidate : null;
}

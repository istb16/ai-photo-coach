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

// Candidates whose ranks are closer than this are equally likely.
const clearLead = 0.09;

// The candidates for the chosen genre, with people of about the same size as one. The likeliest goes first.
function rankSubjects(subjects, genre, intent) {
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
  return candidates
    .map((candidate) => ({
      candidate,
      rank: candidate.confidence + 0.28 * Math.sqrt(candidate.width * candidate.height)
        - 0.14 * Math.abs(candidate.left + candidate.width / 2 - 0.5),
    }))
    .sort((first, second) => second.rank - first.rank);
}

function findTied(ranked) {
  return ranked.filter(({ rank }) => ranked[0].rank - rank < clearLead).map(({ candidate }) => candidate);
}

// Things of one kind side by side, such as fruit on a table, get one frame when none of them leads.
// People have their own rule above.
function groupAlike(tied, candidates) {
  const [{ kind, width, height }] = tied;
  if (kind === "person" || tied.some((other) => other.kind !== kind)) return null;
  const size = Math.sqrt(width * height);
  const alike = candidates.filter((other) => other.kind === kind && Math.sqrt(other.width * other.height) >= size * groupShare);
  return { ...frameAround(alike), kind };
}

// Pick one detected candidate, or one group, for the chosen genre. None when two of different kinds are equally likely.
function mainSubject(subjects, genre, intent) {
  if (genre === "plush") return plushSubject(subjects);
  const ranked = rankSubjects(subjects, genre, intent);
  if (!ranked.length) return null;
  const tied = findTied(ranked);
  return tied.length === 1 ? tied[0] : groupAlike(tied, ranked.map(({ candidate }) => candidate));
}

// Whether a person sits on, or in, a vehicle or an animal. Beside something huge, they are only passing by.
function isRiding(person, ride) {
  const width = Math.min(person.left + person.width, ride.left + ride.width) - Math.max(person.left, ride.left);
  const height = Math.min(person.top + person.height, ride.top + ride.height) - Math.max(person.top, ride.top);
  const size = person.width * person.height;
  return Math.max(0, width) * Math.max(0, height) >= size * 0.3 && size >= ride.width * ride.height * 0.1;
}

// In a saved photo, settle between equally likely subjects where the picture tells: a person and what they ride
// are one subject, and among things of one kind, the one twice as large as the others is meant. The others stay, because
// the suggestions keep them in the picture.
function settleTie(subjects) {
  const ranked = rankSubjects(subjects, "auto");
  const tied = findTied(ranked);
  if (tied.length < 2 || tied.some(({ people }) => people > 1)) return subjects;
  const [largest, next] = tied.sort((first, second) => second.width * second.height - first.width * first.height);
  if (tied.every(({ kind }) => kind === largest.kind)) {
    const isClear = largest.width * largest.height >= next.width * next.height * 2 && Math.min(...Object.values(edgeSpace(largest))) >= 0.01;
    // All of them rank within one lead of the first, so two put this one clearly ahead.
    const chosen = { ...largest, confidence: largest.confidence + 2 * clearLead };
    return isClear ? subjects.map((subject) => subject === largest ? chosen : subject) : subjects;
  }
  const person = tied.find(({ kind }) => kind === "person");
  const ride = tied.find(({ kind }) => ["vehicle", "animal"].includes(kind));
  return tied.length === 2 && person && ride && isRiding(person, ride)
    ? [{ ...frameAround(tied), kind: largest.kind }, ...subjects.filter((subject) => !tied.includes(subject))] : subjects;
}

import { overlap } from "./boxes.js";
import { loadModel } from "./model-session.js";

// Locate faces with four points each: both eyes, the nose and the mouth. Nothing here identifies a person.
const minimumConfidence = 0.45;
// Turned photos show more things that look like faces.
const surely = 0.6;
const mostFaces = 12;
const stride = 4;
// The model knows faces up to about half of its picture, so large ones are found in small copies and small ones in the frame itself.
const shrinks = [4.33, 2.17, 1];
// A person without a face yet gets a closer look at the top of their body.
const zoomSize = 128;
const mostZooms = 4;
// The model frames a face from the brows to the chin. The suggestions count from the hairline, and without the ears.
const frame = { width: 0.89, height: 1.16, rise: 0.04 };

// Read one color of the frame between its pixels. Outside the frame it is black, like its borders.
function readBetween(pixels, size, x, y, channel) {
  const [left, top] = [Math.floor(x), Math.floor(y)];
  let sum = 0;
  for (const [column, row, share] of [
    [left, top, (left + 1 - x) * (top + 1 - y)], [left + 1, top, (x - left) * (top + 1 - y)],
    [left, top + 1, (left + 1 - x) * (y - top)], [left + 1, top + 1, (x - left) * (y - top)],
  ]) {
    if (column >= 0 && row >= 0 && column < size && row < size) sum += share * pixels[(row * size + column) * 4 + channel];
  }
  return sum;
}

// Average the pixels of the frame that fall into one pixel of the copy.
function readAverage(pixels, size, left, top, right, bottom, channel) {
  let sum = 0;
  let count = 0;
  for (let row = Math.floor(top); row < Math.max(Math.floor(top) + 1, Math.floor(bottom)); row += 1) {
    for (let column = Math.floor(left); column < Math.max(Math.floor(left) + 1, Math.floor(right)); column += 1) {
      if (column >= 0 && row >= 0 && column < size && row < size) sum += pixels[(row * size + column) * 4 + channel];
      count += 1;
    }
  }
  return sum / count;
}

// Copy an area of the frame as RGB from -1 to 1. The model needs sides that are multiples of 32, and the rest stays black.
function readPixels(ort, pixels, size, area, across, down) {
  const [width, height] = [across, down].map((side) => Math.ceil(side / 32) * 32);
  const count = width * height;
  const channels = new Float32Array(count * 3).fill(-1);
  const [stepX, stepY] = [area.width / across, area.height / down];
  const enlarges = stepX < 1;
  for (let y = 0; y < down; y += 1) {
    const top = area.y + y * stepY;
    for (let x = 0; x < across; x += 1) {
      const left = area.x + x * stepX;
      for (let channel = 0; channel < 3; channel += 1) {
        const value = enlarges ? readBetween(pixels, size, left + (stepX - 1) / 2, top + (stepY - 1) / 2, channel)
          : readAverage(pixels, size, left, top, left + stepX, top + stepY, channel);
        channels[count * channel + y * width + x] = value / 127.5 - 1;
      }
    }
  }
  return new ort.Tensor("float32", channels, [1, 3, height, width]);
}

// Positions are returned as shares of the photo area. `toShare` turns a place in the copy into one.
function decode({ scores, places }, { toShare, scaleX, scaleY }) {
  const [, , rows, columns] = scores.dims;
  const count = rows * columns;
  const values = places.data;
  const hits = [];
  for (let cell = 0; cell < count; cell += 1) {
    const confidence = 1 / (1 + Math.exp(-scores.data[cell]));
    if (confidence < minimumConfidence) continue;
    const centerX = (cell % columns + 0.5) * stride;
    const centerY = (Math.floor(cell / columns) + 0.5) * stride;
    const pointAt = (index) => toShare(centerX + values[count * index + cell], centerY + values[count * (index + 1) + cell]);
    const middle = pointAt(0);
    const width = values[count * 2 + cell] * scaleX;
    const height = values[count * 3 + cell] * scaleY;
    hits.push({
      left: middle.x - width * frame.width / 2,
      top: middle.y - height * (frame.rise + frame.height / 2),
      width: width * frame.width,
      height: height * frame.height,
      confidence,
      points: [4, 6, 8, 10].map(pointAt),
    });
  }
  return hits;
}

// Of the places that overlap, keep the surest.
function pickFaces(hits, picked = []) {
  hits.sort((a, b) => b.confidence - a.confidence);
  for (const hit of hits) {
    if (picked.length === mostFaces) break;
    if (picked.every((other) => overlap(other, hit) <= 0.3)) picked.push(hit);
  }
  return picked;
}

// Compare the middle of the face, away from hair and background, with everything outside its surroundings.
function faceLight(pixels, size, content, face) {
  const inside = { sum: 0, count: 0 };
  const outside = { sum: 0, count: 0 };
  for (let y = Math.ceil(content.y); y < content.y + content.height; y += 2) {
    for (let x = Math.ceil(content.x); x < content.x + content.width; x += 2) {
      const across = Math.abs(x - face.left - face.width / 2) / face.width;
      const along = Math.abs(y - face.top - face.height / 2) / face.height;
      const area = across < 0.3 && along < 0.3 ? inside : across > 0.8 || along > 0.8 ? outside : null;
      if (!area) continue;
      const i = (y * size + x) * 4;
      area.sum += 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
      area.count += 1;
    }
  }
  if (!inside.count || !outside.count) return null;
  return { face: inside.sum / inside.count, around: outside.sum / outside.count };
}

function isInside(face, person) {
  const [x, y] = [face.left + face.width / 2, face.top + face.height / 2];
  return x >= person.left && x <= person.left + person.width && y >= person.top && y <= person.top + person.height;
}

// A square around the head and shoulders of a person, in pixels of the frame.
function topOf(person, content) {
  const [width, height] = [person.width * content.width, person.height * content.height];
  const side = Math.max(24, 0.69 * Math.min(Math.max(width, height), 1.5 * Math.min(width, height)));
  return {
    x: content.x + person.left * content.width + (width - side) / 2,
    y: content.y + person.top * content.height + Math.min(height, side) / 2 - 0.55 * side,
    width: side,
    height: side,
  };
}

// Turn the frame a quarter to the right.
function turnFrame(pixels, size, content) {
  const source = new Uint32Array(pixels.buffer, pixels.byteOffset, size * size);
  const turned = new Uint32Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) turned[y * size + x] = source[(size - 1 - x) * size + y];
  }
  return {
    pixels: new Uint8ClampedArray(turned.buffer),
    content: { x: size - content.y - content.height, y: content.x, width: content.height, height: content.width },
  };
}

function turnBack({ left, top, width, height, points, ...face }) {
  return { ...face, left: top, top: 1 - left - width, width: height, height: width, points: points.map(({ x, y }) => ({ x: y, y: 1 - x })) };
}

export async function createFaceModel(ort) {
  const run = await loadModel(ort, "faces.74756f64.onnx");

  function look(pixels, size, content, area, across, down) {
    const [stepX, stepY] = [area.width / across, area.height / down];
    const place = {
      scaleX: stepX / content.width,
      scaleY: stepY / content.height,
      toShare: (x, y) => ({ x: (area.x + x * stepX - content.x) / content.width, y: (area.y + y * stepY - content.y) / content.height }),
    };
    return run(readPixels(ort, pixels, size, area, across, down), (outputs) => decode(outputs, place));
  }

  async function lookAll(pixels, size, content) {
    const hits = [];
    for (const shrink of shrinks) {
      const [across, down] = [content.width, content.height].map((side) => Math.max(1, Math.round(side / shrink)));
      hits.push(...await look(pixels, size, content, content, across, down));
    }
    return pickFaces(hits);
  }

  function addLight(pixels, size, content, face) {
    return { ...face, light: faceLight(pixels, size, content, {
      left: content.x + face.left * content.width,
      top: content.y + face.top * content.height,
      width: face.width * content.width,
      height: face.height * content.height,
    }) };
  }

  async function find(pixels, size, content, people = []) {
    const faces = await lookAll(pixels, size, content);
    const largest = [...people].sort((a, b) => b.width * b.height - a.width * a.height).slice(0, mostZooms);
    for (const person of largest) {
      if (faces.some((face) => isInside(face, person))) continue;
      const closer = await look(pixels, size, content, topOf(person, content), zoomSize, zoomSize);
      const [face] = pickFaces(closer.filter((hit) => isInside(hit, person)));
      if (face) pickFaces([face], faces);
    }
    return faces.map((face) => addLight(pixels, size, content, face));
  }

  // Photos may lie on their side. A sideways face can also pass for an upright one, with its eyes in the wrong place, so
  // look at the photo turned both ways too, and keep the faces of the way that shows the surest one.
  async function findAnyWay(pixels, size, content) {
    const right = turnFrame(pixels, size, content);
    const over = turnFrame(right.pixels, size, right.content);
    const left = turnFrame(over.pixels, size, over.content);
    const ways = [
      await lookAll(pixels, size, content),
      (await lookAll(right.pixels, size, right.content)).map(turnBack),
      (await lookAll(left.pixels, size, left.content)).map((face) => turnBack(turnBack(turnBack(face)))),
    ];
    const surest = (faces) => faces[0]?.confidence ?? 0;
    const [upright, ...turned] = ways;
    const best = turned.sort((a, b) => surest(b) - surest(a))[0];
    const faces = surest(best) >= surely && surest(best) > surest(upright) ? best : upright;
    return faces.map((face) => addLight(pixels, size, content, face));
  }

  return { find, findAnyWay };
}

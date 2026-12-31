import { overlap } from "./boxes.js";
import { loadModel } from "./model-session.js";

// Locate faces with four points each: both eyes, the nose and the mouth. Nothing here identifies a person.
// Two looks that agree this much on the place of a face may both be less sure of it.
const agreeing = 0.5;
const mostFaces = 12;
const mostZooms = 4;
// A person without a face yet gets a closer look at the top of their body.
const zoomSize = 128;
// The models frame a face from the brows to the chin. The suggestions count from the hairline, and without the ears.
const frame = { width: 0.89, height: 1.16 };

// Two models look for faces. This one also knows small faces. Its cells are 4 pixels wide.
const wide = {
  surely: 0.6,
  perhaps: 0.35,
  rise: 0.04,
  centerOf(cell, { columns }) {
    return { x: (cell % columns + 0.5) * 4, y: (Math.floor(cell / columns) + 0.5) * 4 };
  },
};
// This one is for selfies: small and quick, and better with faces that fill the picture. It also takes hands, cameras
// and the backs of heads for faces, so another look always has to agree. It looks at 128 pixels, first in 2 places for
// each cell of 8 pixels, then in 6 for each cell of 16.
const near = {
  surely: Infinity,
  perhaps: 0.4,
  rise: 0.08,
  centerOf(cell) {
    const [index, columns, stride] = cell < 512 ? [cell % 256, 16, 8] : [(cell - 512) % 64, 8, 16];
    return { x: (index % columns + 0.5) * stride, y: (Math.floor(index / columns) + 0.5) * stride };
  },
};

// For each pixel of a copy, tell which pixels of the frame it mixes, and how much of each. A smaller copy averages
// everything it covers. A larger one blends the two nearest. What lies outside the frame counts as black, like its borders.
function mixes(start, step, count, size) {
  return Array.from({ length: count }, (_, index) => {
    const middle = start + (index + 0.5) * step;
    const reach = Math.max(step, 1) / 2;
    const [from, to] = [middle - reach, middle + reach];
    const mix = [];
    for (let place = Math.max(0, Math.floor(from)); place < Math.min(size, to); place += 1) {
      mix.push({ place, share: (Math.min(to, place + 1) - Math.max(from, place)) / (2 * reach) });
    }
    return mix;
  });
}

// Copy an area of the frame as RGB from -1 to 1. The models need sides that are multiples of 32, and the rest stays black.
function readPixels(ort, pixels, size, area, across, down) {
  const [width, height] = [across, down].map((side) => Math.ceil(side / 32) * 32);
  const count = width * height;
  const channels = new Float32Array(count * 3).fill(-1);
  const columns = mixes(area.x, area.width / across, across, size);
  const rows = mixes(area.y, area.height / down, down, size);
  rows.forEach((mixedRows, y) => columns.forEach((mixedColumns, x) => {
    let [red, green, blue] = [0, 0, 0];
    for (const row of mixedRows) {
      for (const column of mixedColumns) {
        const share = row.share * column.share;
        const i = (row.place * size + column.place) * 4;
        red += share * pixels[i];
        green += share * pixels[i + 1];
        blue += share * pixels[i + 2];
      }
    }
    const target = y * width + x;
    channels[target] = red / 127.5 - 1;
    channels[count + target] = green / 127.5 - 1;
    channels[count * 2 + target] = blue / 127.5 - 1;
  }));
  return new ort.Tensor("float32", channels, [1, 3, height, width]);
}

// Positions are returned as shares of the photo area. `toShare` turns a place in the copy into one.
function decode({ scores, places }, { perhaps, rise, centerOf }, { toShare, scaleX, scaleY }) {
  const count = scores.data.length;
  const grid = { columns: scores.dims.at(-1) };
  const values = places.data;
  const hits = [];
  for (let cell = 0; cell < count; cell += 1) {
    const confidence = 1 / (1 + Math.exp(-scores.data[cell]));
    if (confidence < perhaps) continue;
    const center = centerOf(cell, grid);
    const pointAt = (index) => toShare(center.x + values[count * index + cell], center.y + values[count * (index + 1) + cell]);
    const middle = pointAt(0);
    const width = values[count * 2 + cell] * scaleX;
    const height = values[count * 3 + cell] * scaleY;
    hits.push({
      left: middle.x - width * frame.width / 2,
      top: middle.y - height * (rise + frame.height / 2),
      width: width * frame.width,
      height: height * frame.height,
      confidence,
      points: [4, 6, 8, 10].map(pointAt),
    });
  }
  return hits;
}

// `looks` holds the model and the faces of each look. Of the places that overlap, keep the surest.
function pickFaces(looks) {
  const hits = looks.flatMap((look) => look.found.map((face) => ({ look, face })))
    .sort((a, b) => b.face.confidence - a.face.confidence);
  const isSeenTwice = ({ look, face }) => hits.some((other) => other.look !== look && overlap(other.face, face) > agreeing);
  const picked = [];
  for (const hit of hits) {
    if (picked.length === mostFaces) break;
    if (picked.some((other) => overlap(other, hit.face) > 0.3)) continue;
    if (hit.face.confidence >= hit.look.model.surely || isSeenTwice(hit)) picked.push(hit.face);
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

// A square around the whole photo, which takes this share of it. The models miss faces that reach the edges of their
// picture, so it needs a black border.
function around(content, share) {
  const side = Math.max(content.width, content.height) / share;
  return { x: content.x + (content.width - side) / 2, y: content.y + (content.height - side) / 2, width: side, height: side };
}

// A square around the head and shoulders of a person, in pixels of the frame.
function topOf(person, content, share, above) {
  const [width, height] = [person.width * content.width, person.height * content.height];
  const side = Math.max(24, share * Math.min(Math.max(width, height), 1.5 * Math.min(width, height)));
  return {
    x: content.x + person.left * content.width + (width - side) / 2,
    y: content.y + person.top * content.height + Math.min(height, side) / 2 - (0.5 + above) * side,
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
  const [runWide, runNear] = await Promise.all(["faces.74756f64.onnx", "near-faces.797e96b2.onnx"].map((file) => loadModel(ort, file)));

  async function look(model, pixels, size, content, area, across = zoomSize, down = across) {
    const [stepX, stepY] = [area.width / across, area.height / down];
    const place = {
      scaleX: stepX / content.width,
      scaleY: stepY / content.height,
      toShare: (x, y) => ({ x: (area.x + x * stepX - content.x) / content.width, y: (area.y + y * stepY - content.y) / content.height }),
    };
    const run = model === near ? runNear : runWide;
    const found = await run(readPixels(ort, pixels, size, area, across, down), (outputs) => decode(outputs, model, place));
    return { model, found };
  }

  // Large faces are found in small copies, which take little time.
  async function lookBriefly(pixels, size, content) {
    const [across, down] = [content.width, content.height].map((side) => Math.max(1, Math.round(side / 2.17)));
    return [
      await look(wide, pixels, size, content, around(content, 0.625)),
      await look(near, pixels, size, content, around(content, 0.75)),
      await look(wide, pixels, size, content, content, across, down),
    ];
  }

  // Small faces show only in the frame itself.
  function lookClosely(pixels, size, content) {
    return look(wide, pixels, size, content, content, Math.round(content.width), Math.round(content.height));
  }

  async function lookAll(pixels, size, content) {
    return pickFaces([...await lookBriefly(pixels, size, content), await lookClosely(pixels, size, content)]);
  }

  function addLight(pixels, size, content, face) {
    return { ...face, light: faceLight(pixels, size, content, {
      left: content.x + face.left * content.width,
      top: content.y + face.top * content.height,
      width: face.width * content.width,
      height: face.height * content.height,
    }) };
  }

  async function find(pixels, size, content, people) {
    const looks = await lookBriefly(pixels, size, content);
    let faces = pickFaces(looks);
    const largest = [...people].sort((a, b) => b.width * b.height - a.width * a.height);
    const isFaceless = (person) => !faces.some((face) => isInside(face, person));
    if (largest.some(isFaceless)) {
      looks.push(await lookClosely(pixels, size, content));
      faces = pickFaces(looks);
      for (const person of largest.slice(0, mostZooms).filter(isFaceless)) {
        const zooms = [
          await look(wide, pixels, size, content, topOf(person, content, 0.69, 0.05)),
          await look(near, pixels, size, content, topOf(person, content, 1.15, 0)),
        ];
        looks.push(...zooms.map(({ model, found }) => ({ model, found: found.filter((face) => isInside(face, person)) })));
      }
      faces = pickFaces(looks);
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
    const faces = surest(best) >= wide.surely && surest(best) > surest(upright) ? best : upright;
    return faces.map((face) => addLight(pixels, size, content, face));
  }

  return { find, findAnyWay };
}

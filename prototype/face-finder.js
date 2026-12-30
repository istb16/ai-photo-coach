"use strict";

// Find the faces of a photo and the points on them. The models load when a face is first corrected, not before.
const faceFinder = (() => {
  const pointsSize = 256;
  const mostFaces = 8;
  // Smaller faces have too few pixels to correct.
  const smallestFace = 48;
  const results = new WeakMap();
  const waiting = [];
  let onChange = () => {};

  // Read the points of one face, turned upright, in pixels of the photo.
  async function readPoints(image, detector, { x, y, size, angle }) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = pointsSize;
    const drawing = canvas.getContext("2d", { colorSpace: "srgb", willReadFrequently: true });
    const scale = pointsSize / size;
    drawing.imageSmoothingQuality = "high";
    drawing.translate(pointsSize / 2, pointsSize / 2);
    drawing.scale(scale, scale);
    drawing.rotate(-angle);
    drawing.drawImage(image, -x, -y);
    const { score, points } = await detector.findFacePoints(drawing.getImageData(0, 0, pointsSize, pointsSize).data);
    const [cos, sin] = [Math.cos(angle) * size, Math.sin(angle) * size];
    return {
      score, points: points.map((point) => ({
        x: x + (point.x - 0.5) * cos - (point.y - 0.5) * sin, y: y + (point.x - 0.5) * sin + (point.y - 0.5) * cos,
      })),
    };
  }

  // The square around a face that the model expects, from the points found so far.
  function squareAround(points, angle) {
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const across = points.map(({ x, y }) => x * cos + y * sin);
    const along = points.map(({ x, y }) => y * cos - x * sin);
    const [left, right, top, bottom] = [Math.min(...across), Math.max(...across), Math.min(...along), Math.max(...along)];
    const [u, v] = [(left + right) / 2, (top + bottom) / 2];
    return { x: u * cos - v * sin, y: u * sin + v * cos, size: 1.5 * Math.max(right - left, bottom - top), angle };
  }

  async function find(source) {
    const resource = openImage(source);
    let detector = null;
    try {
      const { image } = resource;
      await image.decode();
      const { naturalWidth: width, naturalHeight: height } = image;
      detector = createPhotoDetector();
      await detector.start({ onlyFaces: true });
      const found = (await detector.findFaces(image, [0, 0, width, height]))
        .filter((face) => face.width * width >= smallestFace)
        .sort((first, second) => second.width * second.height - first.width * first.height).slice(0, mostFaces);
      const faces = [];
      for (const face of found) {
        const [first, second] = face.points.slice(0, 2).map(({ x, y }) => ({ x: x * width, y: y * height }));
        const angle = Math.atan2(second.y - first.y, second.x - first.x);
        const box = { x: (face.left + face.width / 2) * width, y: (face.top + face.height / 2) * height, angle };
        box.size = 1.5 * Math.max(face.width * width, face.height * height);
        const rough = await readPoints(image, detector, box);
        if (rough.score < -5) continue;
        // The first look places the face, and the second one reads it from where the model expects it.
        const right = rough.points[33];
        const left = rough.points[263];
        const { score, points } = await readPoints(image, detector,
          squareAround(rough.points, Math.atan2(left.y - right.y, left.x - right.x)));
        if (score > 0) faces.push(points);
      }
      return faces;
    } finally {
      detector?.close();
      releaseImage(resource);
    }
  }

  async function run() {
    const [source] = waiting;
    let faces = null;
    try {
      faces = await find(source);
      results.set(source, faces);
    } catch {
      // Without a result, the next change of a control tries again.
    }
    waiting.shift();
    onChange(source, faces);
    if (waiting.length) run();
  }

  function look(source) {
    if (results.has(source) || waiting.includes(source)) return;
    waiting.push(source);
    if (waiting.length === 1) run();
  }

  return {
    look,
    // Undefined until the photo has been read.
    faces: (source) => results.get(source),
    isLooking: (source) => waiting.includes(source),
    onChange: (listener) => { onChange = listener; },
  };
})();

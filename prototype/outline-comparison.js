// Compare the subject with the background on both sides of its outline. Unlike a frame, the outline leaves out
// the sky or the street that shows between an arm and the body.
const reach = 3;

// Colors as people see their differences (CIELAB).
function perceived(red, green, blue) {
  const [r, g, b] = [red, green, blue].map((value) => {
    const share = value / 255;
    return share > 0.04045 ? ((share + 0.055) / 1.055) ** 2.4 : share / 12.92;
  });
  const [x, y, z] = [
    (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505,
    0.2126 * r + 0.7152 * g + 0.0722 * b,
    (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089,
  ].map((value) => value > 0.008856 ? Math.cbrt(value) : 7.787 * value + 16 / 116);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

// Cells whose neighbors all belong to the same side. The blurred edge between the sides has the colors of both.
function withoutEdge(side, size) {
  return side.map((belongs, cell) => {
    const x = cell % size;
    return Number(belongs && (x === 0 || side[cell - 1]) && (x === size - 1 || side[cell + 1])
      && (cell < size || side[cell - size]) && (cell >= side.length - size || side[cell + size]));
  });
}

const cellsOf = (side) => Array.from(side.keys()).filter((cell) => side[cell]);
const atShare = (values, share) => values.sort((first, second) => first - second)[Math.floor(values.length * share)];

// How far apart the colors on both sides are along the outline, each averaged over the cells nearby.
function gapsAlongOutline(colors, subject, background, size) {
  const gaps = [];
  for (let cell = 0; cell < subject.length; cell += 1) {
    const x = cell % size;
    const y = Math.floor(cell / size);
    const sums = [[0, 0, 0, 0], [0, 0, 0, 0]];
    for (let row = Math.max(0, y - reach); row <= Math.min(size - 1, y + reach); row += 1) {
      for (let column = Math.max(0, x - reach); column <= Math.min(size - 1, x + reach); column += 1) {
        const near = row * size + column;
        const sum = subject[near] ? sums[0] : background[near] ? sums[1] : null;
        if (!sum) continue;
        for (let channel = 0; channel < 3; channel += 1) sum[channel] += colors[near][channel];
        sum[3] += 1;
      }
    }
    const [own, other] = sums;
    if (Math.min(own[3], other[3]) < 7) continue;
    gaps.push(Math.hypot(...[0, 1, 2].map((channel) => own[channel] / own[3] - other[channel] / other[3])));
  }
  return gaps;
}

// The colors of about 400 cells, spread evenly. They give nearly the same shares as all cells do, in a fraction of the time.
function sampleColors(colors, cells) {
  const step = Math.ceil(cells.length / 400);
  return cells.filter((_, index) => index % step === 0).map((cell) => colors[cell]);
}

// How much of one side has a color that people can hardly tell from those of at least 2% of the other side.
function alikeShare(colors, others) {
  const isAlike = ([light, first, second]) => {
    let count = 0;
    for (const other of others) {
      if ((light - other[0]) ** 2 + (first - other[1]) ** 2 + (second - other[2]) ** 2 < 64) count += 1;
    }
    return count > others.length * 0.02;
  };
  return colors.filter(isAlike).length / colors.length;
}

function deviation(values) {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
}

// `grid` says how much each cell of an area belongs to a subject, `red`, `green` and `blue` are its average colors,
// and `frame` is the subject's frame in cells.
export function compareSides(grid, [red, green, blue], frame, size) {
  const inFrame = (cell) => {
    const x = cell % size + 0.5;
    const y = Math.floor(cell / size) + 0.5;
    return x >= frame.left && x < frame.right && y >= frame.top && y < frame.bottom;
  };
  let certain = 0;
  let undecided = 0;
  for (let cell = 0; cell < grid.length; cell += 1) {
    if (!inFrame(cell)) continue;
    if (grid[cell] > 0.6) certain += 1;
    if (grid[cell] > 0.15 && grid[cell] < 0.85) undecided += 1;
  }
  // A subject among many other things has no clear outline.
  const unclear = undecided / Math.max(1, certain);
  const subject = withoutEdge(Uint8Array.from(grid, (value, cell) => Number(value > 0.6 && inFrame(cell))), size);
  const background = withoutEdge(Uint8Array.from(grid, (value) => Number(value < 0.15)), size);
  const own = cellsOf(subject);
  const others = cellsOf(background);
  // Too little is left of one side to compare it.
  if (own.length < 40 || others.length < 150) {
    return { unclear, lightest: null, around: null, edgeGap: null, alikeInside: null, alikeAround: null, unevenInside: null, unevenAround: null };
  }

  const luma = (cell) => 0.2126 * red[cell] + 0.7152 * green[cell] + 0.0722 * blue[cell];
  const colors = Array.from(grid, (_, cell) => perceived(red[cell], green[cell], blue[cell]));
  const gaps = gapsAlongOutline(colors, subject, background, size);
  const [ownColors, otherColors] = [sampleColors(colors, own), sampleColors(colors, others)];
  return {
    unclear,
    lightest: atShare(own.map(luma), 0.9),
    around: atShare(others.map(luma), 0.5),
    edgeGap: gaps.length < 20 ? null : atShare(gaps, 0.75),
    // How much of the subject has colors of the background, and the other way round.
    alikeInside: alikeShare(ownColors, otherColors),
    alikeAround: alikeShare(otherColors, ownColors),
    // How much the brightness varies on each side.
    unevenInside: deviation(own.map((cell) => colors[cell][0])),
    unevenAround: deviation(others.map((cell) => colors[cell][0])),
  };
}

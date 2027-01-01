// Cut a graph into two sides where the edges between them cost the least (Dinic's algorithm).
const tiny = 1e-6;

// `add` joins two nodes, and `addStart` and `addEnd` join a node to the two sides. After `cut`, `isStart` tells which side
// a node is on. Every edge is stored next to its opposite, so that `edge ^ 1` is the way back.
export function createGraph(nodes, mostEdges) {
  const [start, end] = [nodes, nodes + 1];
  const first = new Int32Array(nodes + 2);
  const following = new Int32Array(2 * mostEdges);
  const target = new Int32Array(2 * mostEdges);
  const room = new Float64Array(2 * mostEdges);
  const level = new Int32Array(nodes + 2);
  const current = new Int32Array(nodes + 2);
  const queue = new Int32Array(nodes + 2);
  const path = new Int32Array(nodes + 2);
  let edges = 0;

  function store(from, to, cost) {
    target[edges] = to;
    room[edges] = cost;
    following[edges] = first[from];
    first[from] = edges;
    edges += 1;
  }

  function add(from, to, cost) {
    store(from, to, cost);
    store(to, from, 0);
  }

  function findLevels() {
    level.fill(-1);
    level[start] = 0;
    queue[0] = start;
    for (let i = 0, length = 1; i < length; i += 1) {
      const node = queue[i];
      for (let edge = first[node]; edge >= 0; edge = following[edge]) {
        if (room[edge] <= tiny || level[target[edge]] >= 0) continue;
        level[target[edge]] = level[node] + 1;
        queue[length] = target[edge];
        length += 1;
      }
    }
    return level[end] >= 0;
  }

  function fillPaths() {
    current.set(first);
    let node = start;
    let length = 0;
    while (true) {
      if (node === end) {
        let narrowest = 0;
        for (let i = 1; i < length; i += 1) if (room[path[i]] < room[path[narrowest]]) narrowest = i;
        const amount = room[path[narrowest]];
        for (let i = 0; i < length; i += 1) {
          room[path[i]] -= amount;
          room[path[i] ^ 1] += amount;
        }
        length = narrowest;
        node = target[path[narrowest] ^ 1];
      }
      let edge = current[node];
      while (edge >= 0 && (room[edge] <= tiny || level[target[edge]] !== level[node] + 1)) edge = following[edge];
      current[node] = edge;
      if (edge >= 0) {
        path[length] = edge;
        length += 1;
        node = target[edge];
      } else if (node === start) {
        return;
      } else {
        level[node] = -1;
        length -= 1;
        node = target[path[length] ^ 1];
      }
    }
  }

  return {
    add,
    addStart: (node, cost) => add(start, node, cost),
    addEnd: (node, cost) => add(node, end, cost),
    clear() { first.fill(-1); edges = 0; },
    cut() { while (findLevels()) fillPaths(); },
    isStart: (node) => level[node] >= 0,
  };
}

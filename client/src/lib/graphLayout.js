// Force layout for the memory graph, on typed arrays so thousands of nodes settle in well under a second of work.
// Repulsion only reaches neighbours within a cutoff, found through a spatial hash, so a step costs about O(n + edges)
// instead of O(n²). Edges pull like springs; in grouped mode every node is also pulled toward its group's anchor
// (a point on a sphere), so categories or topics settle as separate clouds. Pure: the worker
// (components/memories/graphLayout.worker.js) runs it off the main thread, tests run it under Node.

const SPACING = 4;
const CUTOFF = SPACING * 3;
const REPULSION = SPACING * SPACING * 1.5;
const SPRING_LENGTH = SPACING * 1.5;
const SPRING = 0.06;
const ANCHOR = 0.03;
const CENTER = 0.004;
const VELOCITY_KEEP = 0.6;
const MAX_SPEED = SPACING * 2;
export const ALPHA_MIN = 0.005;
// alpha falls from 1 to ALPHA_MIN in about 300 steps
const ALPHA_DECAY = 1 - Math.pow(ALPHA_MIN, 1 / 300);

// mulberry32, so the same graph always starts from the same positions
const seededRandom = seed => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// A random point in a ball of `radius`
const inBall = (random, radius) => {
  for (;;) {
    const x = random() * 2 - 1;
    const y = random() * 2 - 1;
    const z = random() * 2 - 1;
    if (x * x + y * y + z * z <= 1) return [x * radius, y * radius, z * radius];
  }
};

/** Radius of the sphere group anchors sit on, for `count` nodes */
export const anchorRadius = count => SPACING * Math.cbrt(Math.max(count, 1)) * 1.6;

/** `groupCount` anchors spread evenly over a sphere (Fibonacci lattice) as a Float32Array of x, y, z */
export const groupAnchors = (groupCount, radius) => {
  const anchors = new Float32Array(groupCount * 3);
  if (groupCount === 1) return anchors;
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let g = 0; g < groupCount; g++) {
    const y = 1 - (g / (groupCount - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const theta = golden * g;
    anchors[g * 3] = Math.cos(theta) * r * radius;
    anchors[g * 3 + 1] = y * radius;
    anchors[g * 3 + 2] = Math.sin(theta) * r * radius;
  }
  return anchors;
};

/**
 * Starting state. edges: Uint32Array of node index pairs; groups: Int32Array (group of each node, -1 for none) or
 * null for a free layout.
 */
export const createLayoutState = ({ count, edges, groups = null, groupCount = 0, seed = 1 }) => {
  const random = seededRandom(seed);
  const pos = new Float32Array(count * 3);
  const vel = new Float32Array(count * 3);
  const grouped = Boolean(groups) && groupCount > 0;
  const anchors = grouped ? groupAnchors(groupCount, anchorRadius(count)) : null;
  const groupSizes = new Int32Array(Math.max(groupCount, 1));
  if (grouped) for (let i = 0; i < count; i++) if (groups[i] >= 0) groupSizes[groups[i]]++;
  for (let i = 0; i < count; i++) {
    const g = grouped ? groups[i] : -1;
    const [x, y, z] =
      g >= 0
        ? inBall(random, SPACING * Math.cbrt(groupSizes[g]) * 0.8)
        : inBall(random, SPACING * Math.cbrt(Math.max(count, 1)) * 0.9);
    pos[i * 3] = x + (g >= 0 ? anchors[g * 3] : 0);
    pos[i * 3 + 1] = y + (g >= 0 ? anchors[g * 3 + 1] : 0);
    pos[i * 3 + 2] = z + (g >= 0 ? anchors[g * 3 + 2] : 0);
  }
  const tableSize = 1 << Math.ceil(Math.log2(Math.max(count * 2, 16)));
  return {
    count,
    pos,
    vel,
    edges,
    groups: grouped ? groups : null,
    anchors,
    alpha: 1,
    tableSize,
    slotOf: new Int32Array(count),
    slotStart: new Int32Array(tableSize + 1),
    order: new Int32Array(count),
    force: new Float32Array(count * 3),
  };
};

const cellIndex = value => Math.floor(value / CUTOFF);
const hashCell = (x, y, z, mask) =>
  (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & mask;

// Counting sort of the nodes by hash slot, so the nodes of a slot are contiguous in `order`
const buildGrid = state => {
  const { count, pos, slotOf, slotStart, order, tableSize } = state;
  const mask = tableSize - 1;
  slotStart.fill(0);
  for (let i = 0; i < count; i++) {
    const slot = hashCell(
      cellIndex(pos[i * 3]),
      cellIndex(pos[i * 3 + 1]),
      cellIndex(pos[i * 3 + 2]),
      mask
    );
    slotOf[i] = slot;
    slotStart[slot + 1]++;
  }
  for (let s = 0; s < tableSize; s++) slotStart[s + 1] += slotStart[s];
  const fill = slotStart.slice(0, tableSize);
  for (let i = 0; i < count; i++) order[fill[slotOf[i]]++] = i;
};

/** One step; returns the new alpha (the layout is settled below ALPHA_MIN) */
export const layoutStep = state => {
  const { count, pos, vel, edges, groups, anchors, force, order, slotStart, tableSize } = state;
  const alpha = state.alpha;
  const mask = tableSize - 1;
  force.fill(0);
  buildGrid(state);

  const visited = new Int32Array(27);
  for (let i = 0; i < count; i++) {
    const px = pos[i * 3];
    const py = pos[i * 3 + 1];
    const pz = pos[i * 3 + 2];
    const cx = cellIndex(px);
    const cy = cellIndex(py);
    const cz = cellIndex(pz);
    let seen = 0;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const slot = hashCell(cx + dx, cy + dy, cz + dz, mask);
          let repeat = false;
          for (let v = 0; v < seen; v++) if (visited[v] === slot) repeat = true;
          if (repeat) continue;
          visited[seen++] = slot;
          for (let k = slotStart[slot]; k < slotStart[slot + 1]; k++) {
            const j = order[k];
            if (j === i) continue;
            let ex = px - pos[j * 3];
            let ey = py - pos[j * 3 + 1];
            let ez = pz - pos[j * 3 + 2];
            let d2 = ex * ex + ey * ey + ez * ez;
            if (d2 >= CUTOFF * CUTOFF) continue;
            if (d2 < 1e-4) {
              // Two nodes on one spot: push apart along a direction fixed by their indexes
              ex = ((i * 7 + j * 3) % 11) / 11 - 0.5;
              ey = ((i * 5 + j) % 13) / 13 - 0.5;
              ez = 0.1;
              d2 = 0.01;
            }
            const d = Math.sqrt(d2);
            const strength = ((REPULSION / d2) * (1 - d / CUTOFF)) / d;
            force[i * 3] += ex * strength;
            force[i * 3 + 1] += ey * strength;
            force[i * 3 + 2] += ez * strength;
          }
        }
      }
    }
  }

  for (let e = 0; e < edges.length; e += 2) {
    const a = edges[e];
    const b = edges[e + 1];
    if (a === b || a >= count || b >= count) continue;
    const ex = pos[b * 3] - pos[a * 3];
    const ey = pos[b * 3 + 1] - pos[a * 3 + 1];
    const ez = pos[b * 3 + 2] - pos[a * 3 + 2];
    const d = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1e-3;
    const strength = (SPRING * (d - SPRING_LENGTH)) / d;
    force[a * 3] += ex * strength;
    force[a * 3 + 1] += ey * strength;
    force[a * 3 + 2] += ez * strength;
    force[b * 3] -= ex * strength;
    force[b * 3 + 1] -= ey * strength;
    force[b * 3 + 2] -= ez * strength;
  }

  for (let i = 0; i < count; i++) {
    const g = groups ? groups[i] : -1;
    const pull = g >= 0 ? ANCHOR : CENTER;
    for (let axis = 0; axis < 3; axis++) {
      const target = g >= 0 ? anchors[g * 3 + axis] : 0;
      force[i * 3 + axis] += (target - pos[i * 3 + axis]) * pull;
    }
    let vx = (vel[i * 3] + force[i * 3] * alpha) * VELOCITY_KEEP;
    let vy = (vel[i * 3 + 1] + force[i * 3 + 1] * alpha) * VELOCITY_KEEP;
    let vz = (vel[i * 3 + 2] + force[i * 3 + 2] * alpha) * VELOCITY_KEEP;
    const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
    if (speed > MAX_SPEED) {
      vx *= MAX_SPEED / speed;
      vy *= MAX_SPEED / speed;
      vz *= MAX_SPEED / speed;
    }
    vel[i * 3] = vx;
    vel[i * 3 + 1] = vy;
    vel[i * 3 + 2] = vz;
    pos[i * 3] += vx;
    pos[i * 3 + 1] += vy;
    pos[i * 3 + 2] += vz;
  }

  state.alpha = alpha + (0 - alpha) * ALPHA_DECAY;
  return state.alpha;
};

/** Distance from the origin that holds every node: the camera frames this */
export const boundingRadius = (pos, count) => {
  let max = 0;
  for (let i = 0; i < count; i++) {
    const d = Math.hypot(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    if (d > max) max = d;
  }
  return max;
};

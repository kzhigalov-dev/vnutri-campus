import {toWorld} from './geometry.js';

export function pointInPolygon([x, z], polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) {
      inside = !inside;
    }
  }
  return inside;
}

export function segmentDistance(point, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const length = dx * dx + dz * dz;
  const t = length ? Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / length)) : 0;
  return Math.hypot(point[0] - a[0] - t * dx, point[1] - a[1] - t * dz);
}

const SQRT2 = Math.SQRT2;
const DIRS = [
  [-1, 0, 1],
  [1, 0, 1],
  [0, -1, 1],
  [0, 1, 1],
  [-1, -1, SQRT2],
  [1, -1, SQRT2],
  [-1, 1, SQRT2],
  [1, 1, SQRT2],
];

export function createWalkMap(f, {obstacles = [], step = .18, radius = .11} = {}) {
  const scale = 80 / f.imageWidth;
  const polygons = [f.footprint, ...(f.insets || [])].map(poly => poly.map(p => toWorld(f, ...p)));
  const walls = f.walls.map(s => ({a: toWorld(f, s[0], s[1]), b: toWorld(f, s[2], s[3]), r: s[4] * scale / 2 + radius}));
  const rects = [...obstacles, ...f.stairs.map(([x, y, w, h]) => [...toWorld(f, x, y), w * scale, h * scale])];
  const flatPolys = polygons.flat();
  const bounds = {
    minX: Math.min(...flatPolys.map(p => p[0])),
    maxX: Math.max(...flatPolys.map(p => p[0])),
    minZ: Math.min(...flatPolys.map(p => p[1])),
    maxZ: Math.max(...flatPolys.map(p => p[1])),
  };
  const buckets = new Map(), bucketSize = 1.5;
  const bucketKey = (x, z) => `${x},${z}`;
  for (const wall of walls) {
    const x0 = Math.floor((Math.min(wall.a[0], wall.b[0]) - wall.r) / bucketSize);
    const x1 = Math.floor((Math.max(wall.a[0], wall.b[0]) + wall.r) / bucketSize);
    const z0 = Math.floor((Math.min(wall.a[1], wall.b[1]) - wall.r) / bucketSize);
    const z1 = Math.floor((Math.max(wall.a[1], wall.b[1]) + wall.r) / bucketSize);
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const k = bucketKey(x, z);
        let list = buckets.get(k);
        if (!list) {
          list = [];
          buckets.set(k, list);
        }
        list.push(wall);
      }
    }
  }

  function valid(p) {
    if (!Array.isArray(p) || !p.every(Number.isFinite)) return false;
    const poly = polygons.find(item => pointInPolygon(p, item));
    if (!poly) return false;
    for (let i = 0; i < poly.length; i++) {
      if (segmentDistance(p, poly[i], poly[(i + 1) % poly.length]) < radius) return false;
    }
    const localWalls = buckets.get(bucketKey(Math.floor(p[0] / bucketSize), Math.floor(p[1] / bucketSize)));
    if (localWalls) {
      for (let i = 0; i < localWalls.length; i++) {
        if (segmentDistance(p, localWalls[i].a, localWalls[i].b) <= localWalls[i].r) return false;
      }
    }
    for (let i = 0; i < rects.length; i++) {
      const [rx, rz, rw, rd] = rects[i];
      if (p[0] > rx - radius && p[0] < rx + rw + radius && p[1] > rz - radius && p[1] < rz + rd + radius) return false;
    }
    return true;
  }

  function segmentClear(a, b) {
    const count = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (radius * .6)));
    for (let i = 0; i <= count; i++) {
      const t = i / count;
      if (!valid([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])) return false;
    }
    return true;
  }

  function move(from, delta) {
    let p = [...from];
    const count = Math.max(1, Math.ceil(Math.hypot(...delta) / (radius * .6)));
    const dx = delta[0] / count, dz = delta[1] / count;
    for (let i = 0; i < count; i++) {
      const next = [p[0] + dx, p[1] + dz];
      if (valid(next)) p = next;
      else if (valid([p[0] + dx, p[1]])) p[0] += dx;
      else if (valid([p[0], p[1] + dz])) p[1] += dz;
    }
    return p;
  }

  const width = Math.ceil((bounds.maxX - bounds.minX) / step) + 1;
  const height = Math.ceil((bounds.maxZ - bounds.minZ) / step) + 1;
  const total = width * height;
  if (total > 150000) throw Error('Navigation grid exceeds budget');

  const free = new Uint8Array(total);
  const components = new Int32Array(total);
  const point = i => [bounds.minX + (i % width) * step, bounds.minZ + Math.floor(i / width) * step];
  for (let i = 0; i < total; i++) {
    if (valid(point(i))) free[i] = 1;
  }

  const queue = new Int32Array(total);
  const edgeMasks = new Uint16Array(total);
  const dirOffsets = DIRS.map(([dx, dz]) => dz * width + dx);
  let component = 0, largest = 0, largestSize = 0;

  function computeMask(i) {
    let mask = 256;
    const x = i % width, z = Math.floor(i / width);
    const pi = point(i);
    for (let k = 0; k < 8; k++) {
      const [dx, dz] = DIRS[k];
      const nx = x + dx, nz = z + dz;
      if (nx < 0 || nz < 0 || nx >= width || nz >= height) continue;
      const n = nz * width + nx;
      if (!free[n]) continue;
      if (dx && dz && (!free[z * width + nx] || !free[nz * width + x])) continue;
      if (segmentClear(pi, point(n))) mask |= 1 << k;
    }
    edgeMasks[i] = mask;
    return mask;
  }

  for (let i = 0; i < total; i++) {
    if (!free[i] || components[i]) continue;
    component++;
    let head = 0, tail = 1;
    queue[0] = i;
    components[i] = component;
    while (head < tail) {
      const current = queue[head++];
      let mask = edgeMasks[current];
      if (!(mask & 256)) mask = computeMask(current);
      for (let k = 0; k < 8; k++) {
        if (!(mask & (1 << k))) continue;
        const n = current + dirOffsets[k];
        if (!components[n]) {
          components[n] = component;
          queue[tail++] = n;
        }
      }
    }
    if (tail > largestSize) {
      largestSize = tail;
      largest = component;
    }
  }

  function nearestIndex(p, {component: componentId, maxDistance = Infinity, polygon} = {}) {
    let result = -1, distance = maxDistance * maxDistance;
    for (let i = 0; i < total; i++) {
      if (!free[i] || (componentId && components[i] !== componentId)) continue;
      const q = point(i);
      if (polygon && !pointInPolygon(q, polygon)) continue;
      const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
      if (d < distance) {
        distance = d;
        result = i;
      }
    }
    return result;
  }

  function nearest(p, options) {
    const i = nearestIndex(p, options);
    return i < 0 ? null : point(i);
  }

  function spawn() {
    if (!largest) return null;
    const bottom = Math.max(...f.footprint.map(p => p[1]));
    return nearest(toWorld(f, f.imageWidth / 2, bottom - 100), {component: largest});
  }

  // Reusable typed buffers for A* pathfinding
  const gScore = new Float64Array(total);
  const fScore = new Float64Array(total);
  const previous = new Int32Array(total);
  const closed = new Uint8Array(total);
  const heapNodes = new Int32Array(total);

  function route(from, to, {polygon} = {}) {
    if (!valid(from) || !valid(to)) return null;
    const start = nearestIndex(from, {maxDistance: .6});
    const end = nearestIndex(to, {maxDistance: .6, polygon});
    if (start < 0 || end < 0 || components[start] !== components[end]) return null;
    if (!segmentClear(from, point(start)) || !segmentClear(point(end), to)) return null;

    if (start === end) {
      const mid = point(start);
      if (segmentClear(from, to)) return [[...from], [...to]];
      return [[...from], mid, [...to]];
    }

    gScore.fill(Infinity);
    previous.fill(-1);
    closed.fill(0);

    const endX = end % width, endZ = Math.floor(end / width);
    const octile = idx => {
      const dx = Math.abs((idx % width) - endX);
      const dz = Math.abs(Math.floor(idx / width) - endZ);
      return dx + dz + (SQRT2 - 2) * (dx < dz ? dx : dz);
    };

    gScore[start] = 0;
    fScore[start] = octile(start);
    previous[start] = start;
    let heapSize = 1;
    heapNodes[0] = start;

    const pushHeap = idx => {
      let pos = heapSize++;
      while (pos > 0) {
        const parent = (pos - 1) >> 1;
        const parentIdx = heapNodes[parent];
        if (fScore[idx] >= fScore[parentIdx]) break;
        heapNodes[pos] = parentIdx;
        pos = parent;
      }
      heapNodes[pos] = idx;
    };

    const popHeap = () => {
      const top = heapNodes[0];
      const last = heapNodes[--heapSize];
      if (heapSize > 0) {
        let pos = 0;
        const limit = heapSize >> 1;
        while (pos < limit) {
          let child = (pos << 1) + 1;
          const right = child + 1;
          if (right < heapSize && fScore[heapNodes[right]] < fScore[heapNodes[child]]) child = right;
          if (fScore[last] <= fScore[heapNodes[child]]) break;
          heapNodes[pos] = heapNodes[child];
          pos = child;
        }
        heapNodes[pos] = last;
      }
      return top;
    };

    while (heapSize > 0) {
      const current = popHeap();
      if (current === end) break;
      if (closed[current]) continue;
      closed[current] = 1;

      let mask = edgeMasks[current];
      if (!(mask & 256)) mask = computeMask(current);
      const baseG = gScore[current];

      for (let k = 0; k < 8; k++) {
        if (!(mask & (1 << k))) continue;
        const n = current + dirOffsets[k];
        if (closed[n]) continue;
        const tentativeG = baseG + DIRS[k][2];
        if (tentativeG < gScore[n]) {
          previous[n] = current;
          gScore[n] = tentativeG;
          fScore[n] = tentativeG + octile(n);
          pushHeap(n);
        }
      }
    }

    if (previous[end] < 0) return null;
    const path = [];
    for (let i = end; ; i = previous[i]) {
      path.push(point(i));
      if (i === start) break;
    }
    path.reverse();

    // Simplify only segments whose complete swept path is clear.
    const simplified = [valid(from) ? [...from] : path[0]];
    let cursor = 0;
    while (cursor < path.length - 1) {
      let next = cursor + 1;
      while (next + 1 < path.length && segmentClear(simplified.at(-1), path[next + 1])) next++;
      simplified.push(path[next]);
      cursor = next;
    }
    if (valid(to) && segmentClear(simplified.at(-1), to)) simplified.push([...to]);
    for (let i = 1; i < simplified.length; i++) {
      if (!segmentClear(simplified[i - 1], simplified[i])) return null;
    }
    return simplified;
  }

  let defaultPose;
  function sight(p, dx, dz, max = 16) {
    let distance = 0;
    for (let d = .15; d <= max; d += .15) {
      if (!valid([p[0] + dx * d, p[1] + dz * d])) break;
      distance = d;
    }
    return distance;
  }

  function pose(wanted, options = {}) {
    if (!wanted && defaultPose) return {...defaultPose, point: [...defaultPose.point]};
    const candidates = [];
    if (wanted) {
      const p = nearest(wanted, {maxDistance: 1.5, ...options});
      if (p) candidates.push(p);
    } else {
      for (let i = 0; i < total; i++) {
        if (components[i] === largest && (i % width) % 5 === 0 && Math.floor(i / width) % 5 === 0) candidates.push(point(i));
      }
      if (!candidates.length && spawn()) candidates.push(spawn());
    }
    let best = null, score = -Infinity;
    for (const p of candidates) {
      for (let direction = 0; direction < 8; direction++) {
        const angle = direction * Math.PI / 4, dx = Math.cos(angle), dz = Math.sin(angle);
        const clearance = sight(p, dx, dz);
        const back = sight(p, -dx, -dz, 8);
        const side = Math.min(sight(p, -dz, dx, 1), sight(p, dz, -dx, 1));
        const value = clearance + back * .2 + side * .8 - Math.abs(p[0]) * .003;
        if (value > score) {
          score = value;
          best = {point: p, yaw: Math.atan2(-dx, -dz), clearance};
        }
      }
    }
    if (!wanted) defaultPose = best;
    return best ? {...best, point: [...best.point]} : null;
  }

  return {
    valid,
    move,
    nearest,
    route,
    spawn,
    pose,
    segmentClear,
    largestComponent: largest,
    componentAt(p) {
      const i = nearestIndex(p, {maxDistance: step});
      return i < 0 ? 0 : components[i];
    },
    bounds,
    polygons,
    step,
    radius,
    cellCount: total,
    componentCount: component,
  };
}

/*
 * Corrects guesses of the detector once it is known what lies on both sides of them. Pure pixel work for the worker.
 */

export interface DetectedPixels {
  width: number
  height: number
  metersPerPixel: number
  /** Everything that separates areas: walls, openings and repairs, slightly thickened */
  barrier: Uint8Array
  /** Walls that are drawn in the image */
  structural: Uint8Array
  /** Guesses: gaps in walls that were closed */
  windows: Uint8Array
  doorways: Uint8Array
  repairs: Uint8Array
  /** The user's painted corrections (0: none): never changed here */
  manual: Uint8Array | null
  /** How far `barrier` was thickened, in pixels */
  radius: number
}

interface Regions {
  /** 0: barrier, else region number (index in the lists below) */
  labels: Int32Array
  area: number[]
  outside: boolean[]
  box: Box[]
}

/** Deepest barrier that is still one wall or furniture edge (m) */
const MAX_DEPTH = 0.45
/** Smallest leftover worth looking at (m²): below are gaps in letters and lines */
const MIN_LEFTOVER = 0.05
/** A leftover behind a door may be a real small room from this size on (m²) */
const OWN_ROOM = 0.8
/** A leftover joins a room when guesses separate them over at least this length (m) and share of its outline */
const MIN_CONTACT = 0.3
const MIN_CONTACT_SHARE = 0.2
/** Width of a door (m) */
const DOOR = { min: 0.5, max: 1.4 }
const WALL_REACH = 0.35

/** A drawn wall at least this deep (m) right beside a door, along this share of it, means there is no door */
const WALL_DEPTH = 0.08
const WALL_GAP = 0.12
const WALL_SHARE = 0.6

/** Widest gaps that are closed to keep a room inside (m), in this order: the narrowest ones that are enough win */
const LEAK_STEPS = [1.4, 2.4, 3.6]
/** Longest drawn piece of wall that is too short to be found by itself, such as the one between a corner and a door (m) */
const LEAK_JOINT = 0.3
/** Share of such a gap that must be drawn as dark as a wall */
const JOINT_DRAWN = 0.7
/** Wall needed on both sides of such a gap, along it (m) */
const LEAK_WALL = 0.12
/** A closed gap without drawn lines is a door up to this width (m), else a window */
const LEAK_DOOR = 1.1
/** Closed gaps may take this share of a room's outline: a porch between posts is no room */
const LEAK_SHARE = 0.3

interface Box { x0: number; y0: number; x1: number; y1: number }

/** Whether a drawn wall runs along one of the long sides of an opening */
function runsAlongWall({ width, height, metersPerPixel, structural }: DetectedPixels, { x0, y0, x1, y1 }: Box): boolean {
  const depth = Math.max(3, Math.round(WALL_DEPTH / metersPerPixel))
  const gap = Math.max(2, Math.round(WALL_GAP / metersPerPixel))
  const across = x1 - x0 < y1 - y0
  const from = across ? y0 : x0, to = across ? y1 : x1
  return ([-1, 1] as const).some(direction => {
    let covered = 0
    for (let along = from; along <= to; along++) {
      let run = 0
      for (let step = 1; step <= gap + depth && run < depth; step++) {
        const x = across ? (direction < 0 ? x0 : x1) + direction * step : along
        const y = across ? along : (direction < 0 ? y0 : y1) + direction * step
        if (x < 0 || y < 0 || x >= width || y >= height) break
        run = structural[y * width + x] ? run + 1 : 0
      }
      if (run >= depth) covered++
    }
    return covered >= (to - from + 1) * WALL_SHARE
  })
}

function findRegions({ width, height, barrier }: DetectedPixels): Regions {
  const total = width * height
  const labels = new Int32Array(total)
  const queue = new Int32Array(total)
  const regions: Regions = { labels, area: [0], outside: [false], box: [{ x0: 0, y0: 0, x1: 0, y1: 0 }] }
  for (let start = 0; start < total; start++) {
    if (barrier[start] || labels[start]) continue
    const label = regions.area.length
    let head = 0, tail = 1
    let outside = false
    const box = { x0: width, y0: height, x1: 0, y1: 0 }
    queue[0] = start
    labels[start] = label
    const add = (index: number) => {
      if (barrier[index] || labels[index]) return
      labels[index] = label
      queue[tail++] = index
    }
    while (head < tail) {
      const index = queue[head++]
      const x = index % width, y = (index - x) / width
      box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x)
      box.y0 = Math.min(box.y0, y); box.y1 = Math.max(box.y1, y)
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) outside = true
      if (x > 0) add(index - 1)
      if (x < width - 1) add(index + 1)
      if (y > 0) add(index - width)
      if (y < height - 1) add(index + width)
    }
    regions.area.push(tail)
    regions.outside.push(outside)
    regions.box.push(box)
  }
  return regions
}

/** Cells that belong to a drawn wall (thickened like the barrier) or to the user's corrections */
function hardCells({ width, height, structural, manual, radius }: DetectedPixels): Uint8Array {
  const hard = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x
      if (manual?.[index]) hard[index] = 1
      if (!structural[index]) continue
      for (let ny = Math.max(0, y - radius); ny <= Math.min(height - 1, y + radius); ny++) {
        for (let nx = Math.max(0, x - radius); nx <= Math.min(width - 1, x + radius); nx++) hard[ny * width + nx] = 1
      }
    }
  }
  return hard
}

/**
 * A single open gap in the outer wall, such as open French doors or a window drawn in a light color, makes everything
 * behind it part of the outside. Closes gaps between two pieces of wall in one line when that turns open space into a
 * room that is mostly surrounded by walls. `evidence` marks drawn lines, which make a gap a window.
 * First come short gaps that are drawn as dark as a wall (`dark`): those are walls, also beside a corner.
 */
export function closeLeaks(pixels: DetectedPixels, evidence: Uint8Array, dark: Uint8Array, isRoom: (area: number, width: number, height: number) => boolean): void {
  const { width, height, metersPerPixel, barrier, structural, windows, doorways, repairs, manual } = pixels
  const total = width * height
  const minWall = Math.max(3, Math.round(LEAK_WALL / metersPerPixel))
  const depth = Math.max(3, Math.ceil(MAX_DEPTH / metersPerPixel))
  for (const step of [LEAK_JOINT, ...LEAK_STEPS]) {
    const joint = step === LEAK_JOINT
    const maxGap = Math.round(step / metersPerPixel)
    const regions = findRegions(pixels)
    const gaps: { cells: number[]; box: Box; across: boolean }[] = []
    for (const across of [false, true]) {
      const candidates = new Uint8Array(total)
      const length = across ? height : width
      const at = (line: number, p: number) => (across ? p * width + line : line * width + p)
      // Guessed doors and repairs do not count: one between a sofa and the wall would make the wall look thick
      const solid = (index: number) => barrier[index] && !doorways[index] && !repairs[index]
      const thin = (line: number, p: number) => {
        if (!solid(at(line, p))) return false
        let size = 1
        for (const direction of [-1, 1]) {
          for (let next = line + direction; next >= 0 && next < (across ? width : height) && solid(at(next, p)) && size <= depth; next += direction) size++
        }
        return size <= depth
      }
      /** Whether the wall that ends here runs along the gap. Looks a little into it: a curtain or frame may touch its end. */
      const runsAlong = (line: number, end: number, direction: -1 | 1) => {
        for (let inside = 0; inside < minWall + pixels.radius; inside++) if (thin(line, end + direction * inside)) return true
        return false
      }
      for (let line = 0; line < (across ? width : height); line++) {
        let wallStart = -1, wallEnd = -1
        for (let p = 0; p < length; p++) {
          if (!barrier[at(line, p)]) continue
          let end = p
          while (end + 1 < length && barrier[at(line, end + 1)]) end++
          const gap = p - wallEnd - 1
          const inLine = () => wallEnd - wallStart + 1 >= minWall && end - p + 1 >= minWall && runsAlong(line, wallEnd, -1) && runsAlong(line, p, 1)
          const drawn = () => {
            let count = 0
            for (let q = wallEnd + 1; q < p; q++) count += dark[at(line, q)]
            return count >= gap * JOINT_DRAWN
          }
          if (wallEnd >= 0 && gap > (joint ? 0 : 1) && gap <= maxGap && (joint ? drawn() : inLine())) {
            let open = true
            for (let q = wallEnd + 1; q < p && open; q++) open = regions.outside[regions.labels[at(line, q)]] && !manual?.[at(line, q)]
            if (open) for (let q = wallEnd + 1; q < p; q++) candidates[at(line, q)] = 1
          }
          wallStart = p
          wallEnd = end
          p = end
        }
      }
      for (let start = 0; start < total; start++) {
        if (!candidates[start]) continue
        const cells = [start]
        const box = { x0: width, y0: height, x1: 0, y1: 0 }
        candidates[start] = 0
        for (let head = 0; head < cells.length; head++) {
          const index = cells[head]
          const x = index % width, y = (index - x) / width
          box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x)
          box.y0 = Math.min(box.y0, y); box.y1 = Math.max(box.y1, y)
          for (const next of [x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1, index - width, index + width]) {
            if (next < 0 || next >= total || !candidates[next]) continue
            candidates[next] = 0
            cells.push(next)
          }
        }
        const long = across ? box.y1 - box.y0 : box.x1 - box.x0, short = across ? box.x1 - box.x0 : box.y1 - box.y0
        if (short > 0 && short <= depth && (joint || long > short)) gaps.push({ cells, box, across })
      }
    }

    // Close all of them, then open those again that keep no room inside, until nothing changes
    let kept = gaps
    while (kept.length) {
      const closed = barrier.slice()
      for (const gap of kept) for (const index of gap.cells) closed[index] = 1
      const after = findRegions({ ...pixels, barrier: closed })
      const inside = kept.map(({ box, across }) => {
        const side = (direction: -1 | 1) => {
          const counts = new Map<number, number>()
          for (let along = across ? box.y0 : box.x0; along <= (across ? box.y1 : box.x1); along++) {
            for (let reach = 1; reach <= 3; reach++) {
              const x = across ? (direction < 0 ? box.x0 : box.x1) + direction * reach : along
              const y = across ? along : (direction < 0 ? box.y0 : box.y1) + direction * reach
              if (x < 0 || y < 0 || x >= width || y >= height) break
              const label = after.labels[y * width + x]
              if (!label) continue
              counts.set(label, (counts.get(label) ?? 0) + 1)
              break
            }
          }
          return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0
        }
        const one = side(-1), other = side(1)
        if (!one || !other || after.outside[one] === after.outside[other]) return 0
        const label = after.outside[one] ? other : one
        const { x0, y0, x1, y1 } = after.box[label]
        return isRoom(after.area[label], x1 - x0 + 1, y1 - y0 + 1) ? label : 0
      })
      const outline = new Map<number, number>()
      for (let index = 0; index < total; index++) {
        const label = after.labels[index]
        if (!inside.includes(label) || !label) continue
        const x = index % width
        if (closed[index - 1] || closed[index + 1] || closed[index - width] || closed[index + width] || x === 0) outline.set(label, (outline.get(label) ?? 0) + 1)
      }
      const open = new Map<number, number>()
      kept.forEach(({ box, across }, i) => open.set(inside[i], (open.get(inside[i]) ?? 0) + (across ? box.y1 - box.y0 : box.x1 - box.x0) + 1))
      const next = kept.filter((_, i) => inside[i] && open.get(inside[i])! <= outline.get(inside[i])! * LEAK_SHARE)
      if (next.length === kept.length) break
      kept = next
    }
    for (const { cells, box, across } of kept) {
      if (joint) {
        for (const index of cells) barrier[index] = structural[index] = 1
        continue
      }
      const from = across ? box.y0 : box.x0, to = across ? box.y1 : box.x1
      let drawn = false
      for (let line = across ? box.x0 : box.y0; line <= (across ? box.x1 : box.y1) && !drawn; line++) {
        let count = 0
        for (let p = from; p <= to; p++) count += evidence[across ? p * width + line : line * width + p]
        drawn = count >= (to - from + 1) * 0.65
      }
      const kind = !drawn && (to - from + 1) * metersPerPixel <= LEAK_DOOR ? doorways : windows
      for (const index of cells) barrier[index] = kind[index] = 1
    }
  }
}

/**
 * Gives areas that are too small for a room back to the room they were cut from: a bathtub, a shower or a wardrobe whose
 * edge was taken for a closed gap. Only guessed barriers are opened; a piece behind a drawn wall or the user's correction
 * stays apart, and so does one behind a door when it is large enough to be a small room. `isRoom` decides by area, size
 * and how much of its box a region fills.
 */
export function absorbLeftovers(pixels: DetectedPixels, isRoom: (area: number, width: number, height: number) => boolean): void {
  const { width, height, metersPerPixel, barrier, windows, doorways, repairs } = pixels
  const total = width * height
  const depth = Math.max(2, Math.ceil(MAX_DEPTH / metersPerPixel))
  const hard = hardCells(pixels)
  const regions = findRegions(pixels)
  const { labels } = regions
  const room = regions.area.map((area, label) => {
    const { x0, y0, x1, y1 } = regions.box[label]
    return label > 0 && !regions.outside[label] && isRoom(area, x1 - x0 + 1, y1 - y0 + 1)
  })
  const leftovers = regions.area.flatMap((area, label) => label > 0 && !room[label] && !regions.outside[label] && area * metersPerPixel ** 2 >= MIN_LEFTOVER ? [label] : [])
  if (!leftovers.length) return

  const cellsOf = new Map<number, number[]>(leftovers.map(label => [label, []]))
  for (let index = 0; index < total; index++) cellsOf.get(labels[index])?.push(index)
  const around = (index: number) => {
    const x = index % width
    return [x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1, index >= width ? index - width : -1, index < total - width ? index + width : -1]
  }
  /** Steps through guessed barrier cells from a region, at most `depth` */
  const reach = (cells: number[]) => {
    const steps = new Map<number, number>()
    const met = new Set<number>()
    let front = cells
    for (let step = 1; step <= depth && front.length; step++) {
      const next: number[] = []
      for (const index of front) {
        for (const neighbor of around(index)) {
          if (neighbor < 0) continue
          if (labels[neighbor]) met.add(labels[neighbor])
          else if (barrier[neighbor] && !hard[neighbor] && !steps.has(neighbor)) {
            steps.set(neighbor, step)
            next.push(neighbor)
          }
        }
      }
      front = next
    }
    return { steps, met }
  }

  // Large pieces first: a small one between two of them then joins what they became part of
  for (const label of leftovers.sort((a, b) => regions.area[b] - regions.area[a])) {
    const cells = cellsOf.get(label)!
    if (labels[cells[0]] !== label) continue
    const outline = cells.filter(index => around(index).some(neighbor => neighbor < 0 || labels[neighbor] !== label))
    const own = reach(outline)
    let best: { label: number; contact: number; between: number[] } | null = null
    for (const candidate of own.met) {
      if (!room[candidate]) continue
      // Distances from the candidate, only inside what the leftover reached
      const steps = new Map<number, number>()
      let front = [...own.steps.keys()].filter(index => around(index).some(neighbor => neighbor >= 0 && labels[neighbor] === candidate))
      front.forEach(index => steps.set(index, 1))
      for (let step = 2; step <= depth && front.length; step++) {
        const next: number[] = []
        for (const index of front) {
          for (const neighbor of around(index)) {
            if (neighbor >= 0 && own.steps.has(neighbor) && !steps.has(neighbor)) {
              steps.set(neighbor, step)
              next.push(neighbor)
            }
          }
        }
        front = next
      }
      const between = [...steps].flatMap(([index, step]) => step + own.steps.get(index)! <= depth + 1 ? [index] : [])
      const contact = between.filter(index => own.steps.get(index) === 1).length
      if (contact > (best?.contact ?? 0)) best = { label: candidate, contact, between }
    }
    if (!best || best.contact * metersPerPixel < MIN_CONTACT || best.contact < outline.length * MIN_CONTACT_SHARE) continue
    const behindDoor = best.between.filter(index => doorways[index]).length > best.between.filter(index => windows[index] || repairs[index]).length
    if (behindDoor && regions.area[label] * metersPerPixel ** 2 >= OWN_ROOM) continue
    for (const index of best.between) {
      barrier[index] = windows[index] = doorways[index] = repairs[index] = 0
      labels[index] = best.label
    }
    for (const index of cells) labels[index] = best.label
  }
}

/** A gap as wide as a door between two rooms is a door: windows lead outside. Wider ones may be glass walls and stay. */
export function interiorWindowsToDoors(pixels: DetectedPixels, isRoom: (area: number, width: number, height: number) => boolean): void {
  const { width, height, metersPerPixel, barrier, structural, windows, doorways, manual } = pixels
  const total = width * height
  const regions = findRegions(pixels)
  const reach = Math.max(2, Math.ceil(WALL_REACH / metersPerPixel))
  const seen = new Uint8Array(total)
  const queue = new Int32Array(total)
  for (let start = 0; start < total; start++) {
    if (!windows[start] || seen[start] || manual?.[start]) continue
    let head = 0, tail = 1
    let x0 = width, y0 = height, x1 = 0, y1 = 0
    queue[0] = start
    seen[start] = 1
    const add = (index: number) => {
      if (!windows[index] || seen[index]) return
      seen[index] = 1
      queue[tail++] = index
    }
    while (head < tail) {
      const index = queue[head++]
      const x = index % width, y = (index - x) / width
      x0 = Math.min(x0, x); x1 = Math.max(x1, x)
      y0 = Math.min(y0, y); y1 = Math.max(y1, y)
      if (x > 0) add(index - 1)
      if (x < width - 1) add(index + 1)
      if (y > 0) add(index - width)
      if (y < height - 1) add(index + width)
    }
    const across = x1 - x0 + 1 < y1 - y0 + 1
    const length = Math.max(x1 - x0, y1 - y0) + 1
    if (length * metersPerPixel < DOOR.min || length * metersPerPixel > DOOR.max || length < 1.3 * (Math.min(x1 - x0, y1 - y0) + 1)) continue
    /** The region most cells of the gap see on one side */
    const side = (direction: -1 | 1) => {
      const seenHere = new Map<number, number>()
      for (let along = across ? y0 : x0; along <= (across ? y1 : x1); along++) {
        for (let step = 1; step <= reach; step++) {
          const x = across ? (direction < 0 ? x0 : x1) + direction * step : along
          const y = across ? along : (direction < 0 ? y0 : y1) + direction * step
          if (x < 0 || y < 0 || x >= width || y >= height) break
          const index = y * width + x
          if (barrier[index]) continue
          seenHere.set(regions.labels[index], (seenHere.get(regions.labels[index]) ?? 0) + 1)
          break
        }
      }
      let best = 0
      for (const [label, count] of seenHere) if (count > (seenHere.get(best) ?? length / 2)) best = label
      const box = regions.box[best]
      return best && !regions.outside[best] && isRoom(regions.area[best], box.x1 - box.x0 + 1, box.y1 - box.y0 + 1) ? best : 0
    }
    const one = side(-1), other = side(1)
    // Checked here for this gap alone: once it is a door it may touch a real one
    if (!one || !other || one === other || runsAlongWall(pixels, { x0, y0, x1, y1 })) continue
    for (let i = 0; i < tail; i++) {
      windows[queue[i]] = structural[queue[i]] = 0
      doorways[queue[i]] = 1
    }
  }
}

/**
 * The soft edge of a wall can look like a thin window that runs along the wall and into a real opening, which then seems
 * much wider than it is. Takes away the thin parts of an opening that lie beside a drawn wall; they stay barriers.
 */
export function trimOpenings(pixels: DetectedPixels): void {
  const { width, height, metersPerPixel, structural, windows, doorways, manual } = pixels
  const total = width * height
  const depth = Math.max(3, Math.round(WALL_DEPTH / metersPerPixel))
  const queue = new Int32Array(total)
  for (const mask of [windows, doorways]) {
    const seen = new Uint8Array(total)
    for (let start = 0; start < total; start++) {
      if (!mask[start] || seen[start] || manual?.[start]) continue
      let head = 0, tail = 1
      let x0 = width, y0 = height, x1 = 0, y1 = 0
      queue[0] = start
      seen[start] = 1
      const add = (index: number) => {
        if (!mask[index] || seen[index] || manual?.[index]) return
        seen[index] = 1
        queue[tail++] = index
      }
      while (head < tail) {
        const index = queue[head++]
        const x = index % width, y = (index - x) / width
        x0 = Math.min(x0, x); x1 = Math.max(x1, x)
        y0 = Math.min(y0, y); y1 = Math.max(y1, y)
        if (x > 0) add(index - 1)
        if (x < width - 1) add(index + 1)
        if (y > 0) add(index - width)
        if (y < height - 1) add(index + width)
      }
      const across = x1 - x0 < y1 - y0
      const slices = new Map<number, number[]>()
      for (let i = 0; i < tail; i++) {
        const x = queue[i] % width, along = across ? (queue[i] - x) / width : x
        const slice = slices.get(along)
        if (slice) slice.push(queue[i])
        else slices.set(along, [queue[i]])
      }
      const thickest = Math.max(...[...slices.values()].map(slice => slice.length))
      const step = across ? 1 : width
      for (const slice of slices.values()) {
        if (slice.length > thickest / 2) continue
        const beside = ([-1, 1] as const).some(direction => {
          let index = (direction < 0 ? Math.min(...slice) : Math.max(...slice)) + direction * step
          if (!structural[index]) index += direction * step
          for (let i = 0; i < depth; i++, index += direction * step) if (!structural[index]) return false
          return true
        })
        if (beside) for (const index of slice) mask[index] = 0
      }
    }
  }
}

/**
 * A door cuts through a wall, so no wall can run along it: the edge of a wardrobe, a TV panel or a dimension line next to
 * a wall is no door. It stays a barrier and only loses its meaning. The thin lines that outline doors in some plans are
 * not deep enough to count. Not for windows: their drawn frames can be as deep as a thin wall.
 */
export function dropDoorsAlongWalls(pixels: DetectedPixels): void {
  const { width, height, doorways, manual } = pixels
  const total = width * height
  const queue = new Int32Array(total)
  const seen = new Uint8Array(total)
  for (let start = 0; start < total; start++) {
    if (!doorways[start] || seen[start] || manual?.[start]) continue
    let head = 0, tail = 1
    let x0 = width, y0 = height, x1 = 0, y1 = 0
    queue[0] = start
    seen[start] = 1
    const add = (index: number) => {
      if (!doorways[index] || seen[index]) return
      seen[index] = 1
      queue[tail++] = index
    }
    while (head < tail) {
      const index = queue[head++]
      const x = index % width, y = (index - x) / width
      x0 = Math.min(x0, x); x1 = Math.max(x1, x)
      y0 = Math.min(y0, y); y1 = Math.max(y1, y)
      if (x > 0) add(index - 1)
      if (x < width - 1) add(index + 1)
      if (y > 0) add(index - width)
      if (y < height - 1) add(index + width)
    }
    if (runsAlongWall(pixels, { x0, y0, x1, y1 })) for (let i = 0; i < tail; i++) doorways[queue[i]] = 0
  }
}

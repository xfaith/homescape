/*
 * Walls that are drawn as two thin lines without a filling, as many CAD programs do. Between the lines is a closed space
 * that is narrow everywhere and long. Such a space is filled, so the rest of the detection finds a wall as usual. Stairs,
 * floor boards and windows also have narrow spaces between lines, but several side by side: those are never walls.
 * Furniture with narrow parts stands apart from the walls and is left out later. Pure pixel work for the worker.
 */

/** Thickness of a wall between its lines (m) */
const THICKNESS = { min: 0.05, max: 0.42 }
/** A space is at least this long (m), and this many times as long as it is wide */
const MIN_LENGTH = 0.35
const MIN_RATIO = 1.6
/** Widest line between two spaces (m) */
const LINE = 0.07
/** Two spaces are side by side when they share this part of the length of the shorter one */
const BESIDE = 0.45
/** Also without a space: ink this thick both ways is a filled wall or column (m) */
const SOLID = 0.08

/** Distance of every free pixel to the next line or the edge of the image, in pixels (chamfer, a few percent too long) */
function distances(ink: Uint8Array, width: number, height: number): Float32Array {
  const result = new Float32Array(width * height)
  const near = (x: number, y: number) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : result[y * width + x])
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      result[i] = ink[i] ? 0 : Math.min(near(x - 1, y) + 1, near(x, y - 1) + 1, near(x - 1, y - 1) + 1.4, near(x + 1, y - 1) + 1.4)
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x
      if (!ink[i]) result[i] = Math.min(result[i], near(x + 1, y) + 1, near(x, y + 1) + 1, near(x + 1, y + 1) + 1.4, near(x - 1, y + 1) + 1.4)
    }
  }
  return result
}

/** `ink` marks the lines. Returns walls as if they were filled: their inside, their lines, and walls that are filled already. */
export function fillOutlinedWalls(ink: Uint8Array, width: number, height: number, metersPerPixel: number): Uint8Array {
  const total = width * height
  const distance = distances(ink, width, height)
  const labels = new Int32Array(total)
  const queue = new Int32Array(total)
  /** By label: length of a narrow space in pixels, else 0; and whether it is thick enough for a wall */
  const lengths = [0], thickEnough = [false]
  for (let start = 0; start < total; start++) {
    if (ink[start] || labels[start]) continue
    const label = lengths.length
    let head = 0, tail = 1, widest = 0, open = false
    let x0 = width, x1 = 0, y0 = height, y1 = 0
    queue[0] = start
    labels[start] = label
    while (head < tail) {
      const index = queue[head++]
      const x = index % width, y = (index - x) / width
      widest = Math.max(widest, distance[index])
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        open = true
        continue
      }
      for (const next of [index - 1, index + 1, index - width, index + width]) {
        if (ink[next] || labels[next]) continue
        labels[next] = label
        queue[tail++] = next
      }
    }
    // The distance to a line counts the pixel itself
    const thick = Math.max(1, 2 * widest - 1), length = tail / thick, extent = Math.max(x1 - x0, y1 - y0) + 1
    const narrow = !open && thick * metersPerPixel <= THICKNESS.max
      && extent * metersPerPixel >= MIN_LENGTH && length >= thick * MIN_RATIO
    // Thinner ones still show that a space beside them is part of a window or stairs
    lengths.push(narrow ? length : 0)
    thickEnough.push(thick * metersPerPixel >= THICKNESS.min)
  }

  // How much of every space lies beside another one, with only a line in between
  const line = Math.max(2, Math.ceil(LINE / metersPerPixel))
  const contacts = new Map<number, number>()
  for (const step of [1, width]) {
    for (let index = 0; index < total; index++) {
      const label = labels[index]
      if (!lengths[label] || index + step >= total || !ink[index + step]) continue
      let other = index + step
      for (let count = 0; count < line && other < total && ink[other]; count++) other += step
      if (other >= total || ink[other] || (step === 1 && Math.floor(other / width) !== Math.floor(index / width))) continue
      const next = labels[other]
      if (next === label || !lengths[next]) continue
      const key = Math.min(label, next) * lengths.length + Math.max(label, next)
      contacts.set(key, (contacts.get(key) ?? 0) + 1)
    }
  }
  const stacked = new Set<number>()
  for (const [key, contact] of contacts) {
    const one = Math.floor(key / lengths.length), other = key % lengths.length
    if (contact < Math.min(lengths[one], lengths[other]) * BESIDE) continue
    // A long wall beside a short strip stays a wall
    if (contact >= lengths[one] * BESIDE) stacked.add(one)
    if (contact >= lengths[other] * BESIDE) stacked.add(other)
  }

  const result = new Uint8Array(total)
  const inside = (index: number) => lengths[labels[index]] > 0 && thickEnough[labels[index]] && !stacked.has(labels[index])
  for (let index = 0; index < total; index++) {
    if (!inside(index)) continue
    result[index] = 1
    const x = index % width
    // Its own lines, also around corners
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      for (let count = 1, next = index + dx + dy * width; count <= line && x + dx * count >= 0 && x + dx * count < width && next >= 0 && next < total && ink[next]; count++, next += dx + dy * width) result[next] = 1
    }
  }

  // Filled walls and columns in the same plan
  const least = Math.max(line + 1, Math.round(SOLID / metersPerPixel))
  const across = new Uint8Array(total)
  const mark = (from: number, step: number, count: number, visit: (index: number) => void) => {
    for (let k = 0; k < count; k++) visit(from + k * step)
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0, run = 0; x <= width; x++) {
      if (x < width && ink[y * width + x]) run++
      else {
        if (run >= least) mark(y * width + x - run, 1, run, index => { across[index] = 1 })
        run = 0
      }
    }
  }
  for (let x = 0; x < width; x++) {
    for (let y = 0, run = 0; y <= height; y++) {
      if (y < height && ink[y * width + x]) run++
      else {
        if (run >= least) mark((y - run) * width + x, width, run, index => { if (across[index]) result[index] = 1 })
        run = 0
      }
    }
  }
  return result
}

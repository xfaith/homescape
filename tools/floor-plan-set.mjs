/*
 * Random floor plans with exact answers, for `npm run bench:floor-plan`. They are drawn here, so they can be shared freely,
 * unlike most plans found online. They are drawings, not scans or photos: a good score here is needed, but real plans
 * still have to be looked at (the bench also takes a folder of your own plans).
 *
 * Plans come in two groups. Improve detection with the tuning group only. The test group shows whether an improvement also
 * works on plans nobody looked at: do not look at its images or choose values by its score.
 */

export const SETS = { tune: 1, test: 100_001 }
/** Plans per group unless told otherwise */
export const DEFAULT_COUNT = 40

/**
 * Draws plan number `seed`. Runs in the page (it is passed there as text), so it must not use anything from outside.
 * Returns the canvas, its width in metres, what it looks like, the inner area of the rooms as a raster (`labels`, room
 * numbers from 1, `size` cells wide) and the centers of doors and windows in normalized coordinates.
 */
export function drawRandomPlan(seed) {
  // The same seed has to give the same plan everywhere: whole numbers only (mulberry32), and drawn by the processor, since
  // graphics cards differ
  let state = Math.imul(seed, 0x9e3779b1) >>> 0
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
  const drawing = target => target.getContext('2d', { willReadFrequently: true })
  const between = (min, max) => min + random() * (max - min)
  const chance = share => random() < share
  const pick = list => list[Math.floor(random() * list.length)]
  const shuffled = list => {
    const result = [...list]
    for (let i = result.length - 1; i > 0; i--) {
      const other = Math.floor(random() * (i + 1))
      ;[result[i], result[other]] = [result[other], result[i]]
    }
    return result
  }

  // ---- Layout on cells of 10 cm: room numbers, 0 outside

  const CELL = 0.1
  const layout = () => {
    const nx = Math.round(between(75, 150)), nz = Math.round(between(65, 115))
    const cells = new Int32Array(nx * nz)
    let count = 0
    const fill = ([x, z, w, d]) => {
      count++
      for (let row = z; row < z + d; row++) cells.fill(count, row * nx + x, row * nx + x + w)
    }
    const split = (box, limit) => {
      const [x, z, w, d] = box
      const least = 19
      const wide = w > d * 1.15 || (w > d * 0.85 && chance(0.5))
      const size = wide ? w : d
      if (w * d * CELL * CELL < limit || size < 2 * least) return fill(box)
      const at = Math.round(between(least, size - least))
      if (wide) {
        split([x, z, at, d], limit)
        split([x + at, z, w - at, d], limit)
      } else {
        split([x, z, w, at], limit)
        split([x, z + at, w, d - at], limit)
      }
    }
    const limit = () => between(9, 24)
    if (chance(0.55) && nz > 75) {
      // A hallway through the whole home
      const hall = Math.round(between(11, 15)), above = Math.round(between(28, nz - hall - 28))
      split([0, 0, nx, above], limit())
      fill([0, above, nx, hall])
      split([0, above + hall, nx, nz - above - hall], limit())
    } else split([0, 0, nx, nz], limit())
    if (chance(0.4)) {
      // A corner that is not part of the home
      const w = Math.round(between(20, nx * 0.4)), d = Math.round(between(20, nz * 0.4))
      const x = chance(0.5) ? 0 : nx - w, z = chance(0.5) ? 0 : nz - d
      for (let row = z; row < z + d; row++) cells.fill(0, row * nx + x, row * nx + x + w)
    }
    return { nx, nz, cells }
  }

  /** Straight pieces of wall between two different rooms, or a room and the outside */
  const wallsOf = ({ nx, nz, cells }) => {
    const at = (x, z) => (x < 0 || z < 0 || x >= nx || z >= nz ? 0 : cells[z * nx + x])
    const walls = []
    for (const along of [true, false]) {
      for (let line = 0; line <= (along ? nz : nx); line++) {
        let open = null
        for (let p = 0; p <= (along ? nx : nz); p++) {
          const inside = p < (along ? nx : nz)
          const a = !inside ? 0 : along ? at(p, line - 1) : at(line - 1, p), b = !inside ? 0 : along ? at(p, line) : at(line, p)
          if (open && open.a === a && open.b === b) continue
          if (open) walls.push({ ...open, to: p })
          open = a !== b ? { along, line, from: p, a, b } : null
        }
      }
    }
    return walls
  }

  /** Rooms everywhere at least 1 m wide, in one piece, and not too small */
  const sound = ({ nx, nz, cells }) => {
    const rooms = [...new Set(cells)].filter(Boolean)
    if (rooms.length < 4 || rooms.length > 14) return false
    for (const room of rooms) {
      const covered = new Uint8Array(cells.length)
      let area = 0
      for (let z = 0; z < nz; z++) {
        for (let x = 0; x < nx; x++) {
          if (cells[z * nx + x] !== room) continue
          area++
          if (x + 10 > nx || z + 10 > nz) continue
          let all = true
          for (let row = z; row < z + 10 && all; row++) for (let column = x; column < x + 10 && all; column++) all = cells[row * nx + column] === room
          if (all) for (let row = z; row < z + 10; row++) covered.fill(1, row * nx + x, row * nx + x + 10)
        }
      }
      if (area * CELL * CELL < 3 || cells.some((value, index) => value === room && !covered[index])) return false
    }
    return true
  }

  let plan
  do {
    plan = layout()
    // Open plan: two neighbors become one room, often in an L shape
    if (chance(0.5)) {
      const wall = pick(wallsOf(plan).filter(({ a, b, from, to }) => a && b && to - from > 24))
      if (wall) plan.cells.forEach((value, index) => { if (value === wall.b) plan.cells[index] = wall.a })
    }
  } while (!sound(plan))
  const numbers = new Map([...new Set(plan.cells)].filter(Boolean).map((room, index) => [room, index + 1]))
  plan.cells = plan.cells.map(value => numbers.get(value) ?? 0)
  const rooms = numbers.size
  const walls = wallsOf(plan)

  // ---- Look

  const look = pick([
    { name: 'black', wall: '#101114', weight: 3 }, { name: 'black', wall: '#1c1c1c', weight: 1 },
    { name: 'gray walls', wall: '#8b8f96', dark: true }, { name: 'gray walls', wall: '#6f7379', dark: true },
    { name: 'colored walls', wall: pick(['#b5533c', '#3f6fa8', '#4d8a5c', '#c08a2e']), dark: true },
    { name: 'hatched', wall: '#141414', hatch: true }, { name: 'outlined', wall: '#141414', outline: true },
    { name: 'white on blue', wall: '#f4f8ff', back: '#1f4e9c', thin: '#cfe0ff' },
    { name: 'colored floors', wall: '#26282c', floors: true }, { name: 'wooden floors', wall: '#202020', wood: true },
    { name: 'scan', wall: '#35322d', back: '#e8e3d6', thin: '#57524a', noise: true },
  ])
  const back = look.back ?? '#ffffff', thin = look.thin ?? '#3c4046'
  const outer = look.outline ? between(0.25, 0.4) : between(0.18, 0.4), inner = look.hatch || look.outline ? between(0.14, 0.2) : between(0.08, 0.18)
  const furniture = chance(0.7), labels = chance(0.85), dimensions = chance(0.6)
  const doorStyle = pick(['arc', 'arc', 'arc', 'thin arc', 'leaf', 'gap'])
  const windowStyle = pick(['lines', 'lines', 'box', 'three lines'])
  const margin = between(0.8, 2)
  const widthM = plan.nx * CELL + 2 * margin, depthM = plan.nz * CELL + 2 * margin
  const px = Math.min(pick([45, 60, 80, 110]), 1900 / widthM)
  const line = Math.max(1, between(0.015, 0.03) * px)

  const canvas = document.createElement('canvas')
  canvas.width = Math.round(widthM * px)
  canvas.height = Math.round(depthM * px)
  let g = drawing(canvas)
  g.fillStyle = back
  g.fillRect(0, 0, canvas.width, canvas.height)
  const X = x => (x * CELL + margin) * px
  const rect = (x, y, w, h) => g.fillRect(x, y, w, h)

  const floorColors = ['#f5dcb0', '#bcdff0', '#cbe8bd', '#f2c9d8', '#e0d5f0', '#faeaa8', '#d8e0e6', '#ffd9c7']
  for (let z = 0; z < plan.nz; z++) {
    for (let x = 0; x < plan.nx; x++) {
      const room = plan.cells[z * plan.nx + x]
      if (!room) continue
      if (look.floors) g.fillStyle = floorColors[room % floorColors.length]
      else if (look.wood) g.fillStyle = `hsl(32, 38%, ${64 + ((Math.floor(z / 2) * 37) % 9)}%)`
      else continue
      rect(X(x), X(z), CELL * px + 1, CELL * px + 1)
    }
  }
  const floorAt = room => (look.floors && room ? floorColors[room % floorColors.length] : look.wood && room ? 'hsl(32, 38%, 68%)' : back)

  // ---- Walls

  const thick = ({ a, b }) => (a && b ? inner : outer)
  const boxOf = (wall, from = wall.from, to = wall.to, grow = 0) => {
    const t = thick(wall) * px, start = X(from) - grow, length = (to - from) * CELL * px + 2 * grow
    return wall.along ? [start, X(wall.line) - t / 2, length, t] : [X(wall.line) - t / 2, start, t, length]
  }
  const boxes = walls.map(wall => boxOf(wall, wall.from, wall.to, (Math.max(thick(wall), inner) * px) / 2))
  if (look.hatch || look.outline) {
    g.save()
    g.beginPath()
    for (const box of boxes) g.rect(...box)
    g.clip()
    g.strokeStyle = look.wall
    if (look.hatch) {
      g.lineWidth = Math.max(1, 0.015 * px)
      for (let d = -canvas.height; d < canvas.width; d += Math.max(3, 0.05 * px)) {
        g.beginPath()
        g.moveTo(d, canvas.height)
        g.lineTo(d + canvas.height, 0)
        g.stroke()
      }
    }
    g.restore()
    // The outline of all walls together, without lines across junctions
    const edge = Math.max(1.5, 0.03 * px)
    const shape = document.createElement('canvas')
    shape.width = canvas.width
    shape.height = canvas.height
    const s = drawing(shape)
    s.fillStyle = look.wall
    for (const box of boxes) s.fillRect(...box)
    s.globalCompositeOperation = 'destination-out'
    for (const [x, y, w, h] of boxes) s.fillRect(x + edge, y + edge, w - 2 * edge, h - 2 * edge)
    g.drawImage(shape, 0, 0)
  } else {
    g.fillStyle = look.wall
    for (const box of boxes) rect(...box)
  }

  // Inner area of the rooms: their cells without the walls
  const size = 700
  const labelCanvas = document.createElement('canvas')
  labelCanvas.width = size
  labelCanvas.height = Math.round((size * canvas.height) / canvas.width)
  const l = drawing(labelCanvas)
  l.scale(size / canvas.width, size / canvas.width)
  const labelsOut = new Int32Array(labelCanvas.width * labelCanvas.height)
  l.fillStyle = '#000'
  for (const box of boxes) l.fillRect(...box)
  const wallPixels = l.getImageData(0, 0, labelCanvas.width, labelCanvas.height).data
  for (let i = 0; i < labelsOut.length; i++) {
    if (wallPixels[i * 4 + 3] > 127) continue
    const x = Math.floor((((i % size) + 0.5) / size * widthM - margin) / CELL), z = Math.floor(((Math.floor(i / size) + 0.5) / size * widthM - margin) / CELL)
    if (x >= 0 && z >= 0 && x < plan.nx && z < plan.nz) labelsOut[i] = plan.cells[z * plan.nx + x]
  }

  // ---- Doors and windows

  const taken = new Map(walls.map(wall => [wall, []]))
  const centerOf = (wall, at) => {
    const u = X(at), v = X(wall.line)
    return wall.along ? [u / canvas.width, v / canvas.height] : [v / canvas.width, u / canvas.height]
  }
  /** A free place for an opening on a wall (cells), away from its ends; null when there is none */
  const place = (wall, width) => {
    const cells = width / CELL, end = Math.ceil(outer / CELL / 2) + 1.5
    for (let tries = 0; tries < 12; tries++) {
      const room = wall.to - wall.from - 2 * end - cells
      if (room < 0) return null
      // Doors are often close to a corner
      const at = wall.from + end + cells / 2 + (chance(0.5) ? pick([0, room]) : random() * room)
      if (taken.get(wall).every(([from, to]) => at + cells / 2 + 4 < from || at - cells / 2 - 4 > to)) {
        taken.get(wall).push([at - cells / 2, at + cells / 2])
        return at
      }
    }
    return null
  }
  const clear = (wall, at, width, color) => {
    const half = width / CELL / 2
    const [x, y, w, h] = boxOf(wall, at - half, at + half)
    g.fillStyle = color
    if (wall.along) rect(x, y - 1, w, h + 2)
    else rect(x - 1, y, w + 2, h)
    if (look.hatch || look.outline) {
      // The ends of the walls are closed
      g.fillStyle = look.wall
      const edge = Math.max(1.5, 0.03 * px)
      if (wall.along) { rect(x - edge, y, edge, h); rect(x + w, y, edge, h) }
      else { rect(x, y - edge, w, edge); rect(x, y + h, w, edge) }
    }
    return [x, y, w, h]
  }

  const doors = [], windows = []
  /** By door: its hinge and where it opens to (image directions); null when no arc shows it */
  const swings = []
  const addDoor = (wall, width) => {
    const at = place(wall, width)
    if (at === null) return false
    const [x, y, w, h] = clear(wall, at, width, floorAt(wall.b || wall.a))
    doors.push(centerOf(wall, at))
    if (doorStyle === 'gap') {
      swings.push(null)
      return true
    }
    // Hinged at one end of the gap, opening to one side
    const long = width * px, side = wall.a && wall.b ? pick([-1, 1]) : wall.a ? -1 : 1, end = pick([-1, 1])
    swings.push(doorStyle === 'leaf' ? null : { hinge: wall.along ? [-end, 0] : [0, end], opens: wall.along ? [0, side] : [side, 0] })
    g.strokeStyle = thin
    g.save()
    if (wall.along) g.translate(x + w / 2, side < 0 ? y : y + h)
    else {
      g.translate(side < 0 ? x : x + w, y + h / 2)
      g.rotate(-Math.PI / 2)
    }
    // From here the wall runs along x and the door opens toward positive y
    g.scale(end, side)
    g.lineWidth = doorStyle === 'thin arc' ? Math.max(1, line * 0.6) : line
    if (doorStyle === 'leaf') {
      g.lineWidth = line * 1.6
      g.strokeRect(-long / 2, 0, 0.045 * px, long)
    } else {
      g.beginPath()
      g.moveTo(-long / 2, 0)
      g.lineTo(-long / 2, long)
      if (doorStyle === 'thin arc') g.stroke()
      g.arc(-long / 2, 0, long, Math.PI / 2, 0, true)
      g.stroke()
    }
    g.restore()
    return true
  }
  // Every room can be reached: a tree of doors, then a few more
  const reached = new Set([1])
  const inside = walls.filter(({ a, b }) => a && b)
  for (let added = true; added;) {
    added = false
    for (const wall of shuffled(inside)) {
      if (reached.has(wall.a) === reached.has(wall.b)) continue
      if (!addDoor(wall, pick([0.75, 0.8, 0.85, 0.9, 0.95])) && !addDoor(wall, 0.65)) continue
      reached.add(wall.a).add(wall.b)
      added = true
    }
  }
  for (const wall of inside) if (wall.to - wall.from > 35 && chance(0.08)) addDoor(wall, 0.85)
  const outside = walls.filter(({ a, b }) => !a || !b)
  // The entrance
  shuffled(outside).some(wall => addDoor(wall, pick([0.9, 1, 1.1])))
  for (const wall of outside) {
    if (!chance(0.75)) continue
    const width = between(0.7, Math.min(2.4, Math.max(0.8, (wall.to - wall.from) * CELL * 0.5)))
    const at = place(wall, width)
    if (at === null) continue
    const [x, y, w, h] = clear(wall, at, width, back)
    windows.push(centerOf(wall, at))
    g.strokeStyle = thin
    g.lineWidth = line
    const lines = windowStyle === 'lines' ? [0.35, 0.65] : windowStyle === 'three lines' ? [0.04, 0.5, 0.96] : [0.5]
    if (windowStyle === 'box') g.strokeRect(x, y, w, h)
    for (const share of lines) {
      g.beginPath()
      if (wall.along) { g.moveTo(x, y + h * share); g.lineTo(x + w, y + h * share) }
      else { g.moveTo(x + w * share, y); g.lineTo(x + w * share, y + h) }
      g.stroke()
    }
  }

  // ---- Furniture, texts and dimensions

  const names = ['Living', 'Kitchen', 'Bedroom', 'Bath', 'Hall', 'Office', 'Dining', 'Closet', 'Guest', 'Laundry', 'Studio', 'Den', 'Pantry', 'WC']
  for (let room = 1; room <= rooms; room++) {
    const own = []
    plan.cells.forEach((value, index) => { if (value === room) own.push(index) })
    const free = (x, z, w, d) => {
      for (let row = z - 3; row < z + d + 3; row++) for (let column = x - 3; column < x + w + 3; column++) if (row < 0 || column < 0 || row >= plan.nz || column >= plan.nx || plan.cells[row * plan.nx + column] !== room) return false
      return true
    }
    const placed = []
    const apart = (x, z, w, d) => placed.every(([px0, pz0, pw, pd]) => x >= px0 + pw + 2 || px0 >= x + w + 2 || z >= pz0 + pd + 2 || pz0 >= z + d + 2)
    // The name comes first: in the room, clear of its walls and doors
    const open = labels ? own.filter(index => free(index % plan.nx - 4, Math.floor(index / plan.nx) - 1, 8, 3)) : []
    if (open.length) {
      const middle = open[Math.floor(open.length / 2)]
      const x = middle % plan.nx, z = Math.floor(middle / plan.nx)
      placed.push([x - 5, z - 3, 10, 5])
      g.fillStyle = thin
      g.font = `${Math.max(9, Math.round(0.24 * px))}px sans-serif`
      g.textAlign = 'center'
      g.fillText(names[(room + seed) % names.length], X(x), X(z))
    }
    if (furniture && own.length > 600) {
      for (let pieces = 0, tries = 0; pieces < 2 && tries < 40; tries++) {
        const [w, d] = pick([[16, 20], [20, 16], [20, 9], [9, 20], [12, 6], [8, 8], [6, 18]])
        const index = pick(own), x = index % plan.nx, z = Math.floor(index / plan.nx)
        // Not over a door: 1.2 m around each stay free
        const near = doors.some(([dx, dy]) => Math.abs(dx * widthM - margin - (x + w / 2) * CELL) < w * CELL / 2 + 1.2 && Math.abs(dy * depthM - margin - (z + d / 2) * CELL) < d * CELL / 2 + 1.2)
        if (!free(x, z, w, d) || near || !apart(x, z, w, d)) continue
        pieces++
        placed.push([x, z, w, d])
        const box = [X(x), X(z), w * CELL * px, d * CELL * px]
        const solid = look.dark ? chance(0.6) : look.wood && chance(0.5)
        g.lineWidth = line
        g.strokeStyle = solid ? '#17181b' : thin
        if (solid) {
          // Darker than the walls, so brightness alone takes it for one
          g.fillStyle = pick(['#17181b', '#2d3138', '#4a3424'])
          rect(...box)
        } else {
          g.strokeRect(...box)
          if (chance(0.5)) g.strokeRect(box[0] + box[2] * 0.12, box[1] + box[3] * 0.1, box[2] * 0.76, box[3] * 0.25)
          else {
            g.beginPath()
            g.arc(box[0] + box[2] / 2, box[1] + box[3] / 2, Math.min(box[2], box[3]) * 0.35, 0, Math.PI * 2)
            g.stroke()
          }
        }
      }
    }
  }
  if (dimensions) {
    g.strokeStyle = g.fillStyle = thin
    g.font = `${Math.max(9, Math.round(0.24 * px))}px sans-serif`
    g.lineWidth = Math.max(1, line * 0.7)
    const y = X(0) - 0.45 * px
    g.beginPath()
    g.moveTo(X(0), y)
    g.lineTo(X(plan.nx), y)
    for (const x of [X(0), X(plan.nx)]) { g.moveTo(x, y - 5); g.lineTo(x, y + 5) }
    g.stroke()
    g.textAlign = 'center'
    g.fillText(`${(plan.nx * CELL).toFixed(2)} m`, X(plan.nx / 2), y - 4)
  }

  // ---- Wear: smaller, softer, with noise

  if (look.noise || chance(0.25)) {
    const image = g.getImageData(0, 0, canvas.width, canvas.height)
    const strength = look.noise ? 40 : 16, shade = look.noise ? 24 : 0
    for (let i = 0; i < image.data.length; i += 4) {
      const change = (random() - 0.5) * strength - (((i / 4) % canvas.width) / canvas.width) * shade
      for (let channel = 0; channel < 3; channel++) image.data[i + channel] += change
    }
    g.putImageData(image, 0, 0)
  }
  let result = canvas
  if (chance(0.3)) {
    result = document.createElement('canvas')
    const scale = between(0.6, 0.85)
    result.width = Math.round(canvas.width * scale)
    result.height = Math.round(canvas.height * scale)
    g = drawing(result)
    g.imageSmoothingQuality = 'high'
    g.drawImage(canvas, 0, 0, result.width, result.height)
  }
  return { canvas: result, widthM, look: look.name, details: `${doorStyle}, ${windowStyle}, ${Math.round(result.width / widthM)} px/m`, rooms, labels: labelsOut, size, doors, swings, windows, either: [], wall: look.wall }
}

/**
 * Compares a result with the answers: rooms by their area (found when they share at least 75% of it, each result once),
 * doors and windows by their center (at most 0.6 m away). `wrong` openings are none, or of the other kind. Found hinged
 * doors with a drawn arc are also compared by their hinge and the side they open to. Runs in the page.
 */
export function scorePlan(truth, regions, items, widthM, aspect) {
  const { labels, size } = truth
  const rows = labels.length / size
  const areas = new Float64Array(truth.rooms + 1)
  for (const label of labels) areas[label]++
  const shares = regions.map(runs => {
    const shared = new Map()
    let area = 0
    for (const [x, y, w, h] of runs) {
      const x0 = Math.round((x * size) / 1000), x1 = Math.round(((x + w) * size) / 1000)
      const y0 = Math.round((y * rows) / 1000), y1 = Math.round(((y + h) * rows) / 1000)
      for (let row = y0; row < y1; row++) {
        for (let column = x0; column < x1; column++) {
          area++
          const label = labels[row * size + column]
          if (label) shared.set(label, (shared.get(label) ?? 0) + 1)
        }
      }
    }
    return { area, shared }
  })
  const pairs = shares.flatMap(({ area, shared }, region) => [...shared].map(([label, common]) => ({ region, label, overlap: common / (area + areas[label] - common) }))).sort((a, b) => b.overlap - a.overlap)
  const usedRegions = new Set(), usedLabels = new Set()
  let found = 0, overlap = 0
  for (const pair of pairs) {
    if (usedRegions.has(pair.region) || usedLabels.has(pair.label)) continue
    usedRegions.add(pair.region)
    usedLabels.add(pair.label)
    overlap += pair.overlap
    if (pair.overlap >= 0.75) found++
  }
  const depthM = widthM / aspect
  const compare = (kind, answers, others) => {
    const open = [...answers]
    let right = 0, wrong = 0
    const swing = { of: 0, hinge: 0, side: 0, both: 0 }
    for (const item of items.filter(entry => entry.kind === kind)) {
      const distance = ([x, y]) => Math.hypot((x - item.x) * widthM, (y - item.y) * depthM)
      const index = open.reduce((best, answer, i) => (distance(answer) < 0.6 && (best < 0 || distance(answer) < distance(open[best])) ? i : best), -1)
      if (index >= 0) {
        const drawn = kind === 'door' ? truth.swings?.[answers.indexOf(open[index])] : null
        if (drawn && item.toHinge) {
          const same = (one, other) => one[0] * other[0] + one[1] * other[1] > 0.5
          const hinge = same(drawn.hinge, item.toHinge), side = same(drawn.opens, item.toOpen)
          swing.of++
          if (hinge) swing.hinge++
          if (side) swing.side++
          if (hinge && side) swing.both++
        }
        open.splice(index, 1)
        right++
      } else if (!others.some(answer => distance(answer) < 0.6)) wrong++
    }
    return { right, wrong, of: answers.length, ...(kind === 'door' ? { swing } : {}) }
  }
  return {
    rooms: { right: found, of: truth.rooms, extra: regions.length - usedRegions.size, overlap: overlap / truth.rooms },
    doors: compare('door', truth.doors, truth.either),
    windows: compare('window', truth.windows, truth.either),
  }
}

/** Answers for a plan of your own, marked by hand in image pixels. Runs in the page. */
export function markedPlan({ size: [width, height], rooms, doors, windows, either = [] }) {
  const size = 700
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = Math.round((size * height) / width)
  const g = canvas.getContext('2d', { willReadFrequently: true })
  const labels = new Int32Array(canvas.width * canvas.height)
  rooms.forEach((corners, index) => {
    g.clearRect(0, 0, canvas.width, canvas.height)
    g.beginPath()
    for (const [x, y] of corners) g.lineTo((x * size) / width, (y * size) / width)
    g.fill()
    const { data } = g.getImageData(0, 0, canvas.width, canvas.height)
    for (let i = 0; i < labels.length; i++) if (data[i * 4 + 3] > 127) labels[i] = index + 1
  })
  const normalized = list => list.map(([x, y]) => [x / width, y / height])
  return { rooms: rooms.length, labels, size, doors: normalized(doors), windows: normalized(windows), either: normalized(either) }
}

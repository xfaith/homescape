/*
 * Connected cells of a grid (four neighbors). Cells are always visited in the same order: left, right, up, down. Some
 * results depend on it, so it must stay. Pure: it runs in the detection worker.
 */

export interface FloodArea {
  /** In the order they were found; only valid until the next search with the same grid, so copy them to keep them */
  cells: Int32Array
  x0: number
  y0: number
  x1: number
  y1: number
  /** Touches the edge of the grid */
  edge: boolean
}

/**
 * Prepares searches on a grid. `take` decides whether a cell belongs to the area and has to mark it, so that it refuses
 * the same cell the next time. Null when it refuses the first one.
 */
export function floodFill(width: number, height: number) {
  const queue = new Int32Array(width * height)
  return (start: number, take: (index: number) => boolean): FloodArea | null => {
    if (!take(start)) return null
    let tail = 1, edge = false
    let x0 = width, y0 = height, x1 = 0, y1 = 0
    queue[0] = start
    for (let head = 0; head < tail; head++) {
      const index = queue[head]
      const x = index % width, y = (index - x) / width
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) edge = true
      if (x > 0 && take(index - 1)) queue[tail++] = index - 1
      if (x < width - 1 && take(index + 1)) queue[tail++] = index + 1
      if (y > 0 && take(index - width)) queue[tail++] = index - width
      if (y < height - 1 && take(index + width)) queue[tail++] = index + width
    }
    return { cells: queue.subarray(0, tail), x0, y0, x1, y1, edge }
  }
}

/** Calls `visit` for every horizontal run of the cells, from the top left to the bottom right */
export function forEachRun(cells: Int32Array, width: number, visit: (x: number, y: number, length: number) => void): void {
  const sorted = cells.slice().sort()
  for (let i = 0; i < sorted.length; i++) {
    const first = i
    const x = sorted[first] % width
    while (i + 1 < sorted.length && sorted[i + 1] === sorted[i] + 1 && sorted[i + 1] % width > x) i++
    visit(x, (sorted[first] - x) / width, i - first + 1)
  }
}

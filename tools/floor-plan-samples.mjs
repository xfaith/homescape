/*
 * Drawn floor plans with known rooms, for the floor plan checks. `drawSample` runs in the page (it is passed to
 * page.evaluate as text), so it must not use anything from outside. The plans are drawings, not scans: they show that
 * detection handles each style, not how it does on real photos.
 */

export const SAMPLE_STYLES = ['simple', 'detailed', 'colored', 'blueprint', 'whiteOnBlue', 'darkMode', 'hatched', 'furnished', 'scan']

/** Returns a canvas (1200 x 900, 15 m wide) and its rooms in normalized coordinates */
export function drawSample(style, layout = 0) {
  let seed = 7 + layout * 31
  const random = () => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  const W = 1200, H = 900
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const g = canvas.getContext('2d')
  // Rooms as [x0, y0, x1, y1] between wall centers (px), and doors as [x, y, along the x axis]
  const layouts = [
    {
      rooms: [[120, 140, 560, 480], [560, 140, 1080, 440], [120, 480, 400, 780], [400, 480, 560, 780], [560, 440, 820, 780], [820, 440, 1080, 780]],
      doors: [[560, 300, 0], [300, 480, 1], [480, 480, 1], [700, 440, 1], [950, 440, 1]],
    },
    {
      rooms: [[140, 130, 460, 420], [460, 130, 760, 420], [760, 130, 1060, 420], [140, 420, 1060, 530], [140, 530, 520, 790], [520, 530, 720, 790], [720, 530, 1060, 790]],
      doors: [[300, 420, 1], [610, 420, 1], [910, 420, 1], [330, 530, 1], [620, 530, 1], [890, 530, 1]],
    },
  ]
  const { rooms, doors } = layouts[layout % layouts.length]
  const look = {
    simple: { back: '#ffffff', wall: '#111111', thin: '#111111', thick: 16 },
    detailed: { back: '#ffffff', wall: '#181818', thin: '#444444', thick: 12, furniture: true },
    colored: { back: '#ffffff', wall: '#2b2b2b', thin: '#555555', thick: 16, floors: ['#f7d9a8', '#b5dcef', '#c6e6b8', '#f3c6d3', '#e2d5f2', '#fbeaa5', '#d9e2e8'] },
    blueprint: { back: '#f4f8ff', wall: '#1e3a8a', thin: '#3b5bb5', thick: 12 },
    whiteOnBlue: { back: '#1d4ed8', wall: '#ffffff', thin: '#dbeafe', thick: 12 },
    darkMode: { back: '#16181d', wall: '#b9c0cc', thin: '#7d8696', thick: 14, furniture: true },
    hatched: { back: '#ffffff', wall: '#111111', thin: '#222222', thick: 20, hatch: true },
    furnished: { back: '#ffffff', wall: '#303030', thin: '#4a4a4a', thick: 16, wood: true, furniture: true },
    scan: { back: '#e9e5da', wall: '#3a3733', thin: '#5a554e', thick: 14, noise: true },
  }[style]
  g.fillStyle = look.back
  g.fillRect(0, 0, W, H)
  rooms.forEach(([x0, y0, x1, y1], i) => {
    if (look.floors) {
      g.fillStyle = look.floors[i % look.floors.length]
      g.fillRect(x0, y0, x1 - x0, y1 - y0)
    }
    if (look.wood) {
      for (let y = y0; y < y1; y += 18) {
        const tone = 150 + Math.round(random() * 40)
        g.fillStyle = `rgb(${tone + 25}, ${tone - 5}, ${tone - 50})`
        g.fillRect(x0, y, x1 - x0, 18)
      }
    }
  })
  const t = look.thick
  const wall = (x0, y0, x1, y1) => {
    const x = Math.min(x0, x1) - t / 2, y = Math.min(y0, y1) - t / 2
    const w = Math.abs(x1 - x0) + t, h = Math.abs(y1 - y0) + t
    if (!look.hatch) {
      g.fillStyle = look.wall
      g.fillRect(x, y, w, h)
      return
    }
    g.save()
    g.beginPath()
    g.rect(x, y, w, h)
    g.fillStyle = look.back
    g.fill()
    g.clip()
    g.strokeStyle = look.wall
    g.lineWidth = 2
    for (let d = -H; d < W; d += 5) {
      g.beginPath()
      g.moveTo(d, H)
      g.lineTo(d + H, 0)
      g.stroke()
    }
    g.lineWidth = 5
    g.strokeRect(x, y, w, h)
    g.restore()
  }
  for (const [x0, y0, x1, y1] of rooms) {
    wall(x0, y0, x1, y0)
    wall(x0, y1, x1, y1)
    wall(x0, y0, x0, y1)
    wall(x1, y0, x1, y1)
  }
  // Doors: a 0.75 m gap with its swing
  const gap = 60
  doors.forEach(([x, y, along], i) => {
    const room = rooms.findIndex(([x0, y0, x1, y1]) => x > x0 && x < x1 && Math.abs(y - y1) < 2 || y > y0 && y < y1 && Math.abs(x - x1) < 2)
    g.fillStyle = look.floors ? look.floors[Math.max(0, room) % look.floors.length] : look.wood ? 'rgb(190, 160, 115)' : look.back
    if (along) g.fillRect(x - gap / 2, y - t / 2 - 1, gap, t + 2)
    else g.fillRect(x - t / 2 - 1, y - gap / 2, t + 2, gap)
    g.strokeStyle = look.thin
    g.lineWidth = 1.5
    g.beginPath()
    if (along) g.arc(x - gap / 2, y + t / 2, gap, 0, Math.PI / 2)
    else g.arc(x + t / 2, y - gap / 2, gap, 0, Math.PI / 2)
    if (i % 2 === 0) g.stroke()
  })
  g.strokeStyle = look.thin
  g.fillStyle = look.thin
  if (look.furniture) {
    for (const [x0, y0, x1, y1] of rooms) {
      if (x1 - x0 < 220 || y1 - y0 < 220) continue
      g.lineWidth = 1.5
      if (look.wood) {
        g.fillStyle = '#6f88b5'
        g.fillRect(x0 + 40, y0 + 40, 110, 60)
        g.fillStyle = '#7a4a2a'
        g.beginPath()
        g.arc(x1 - 80, y1 - 80, 32, 0, Math.PI * 2)
        g.fill()
        g.fillStyle = look.thin
      } else {
        g.strokeRect(x0 + 40, y0 + 40, 110, 60)
        g.strokeRect(x0 + 46, y0 + 46, 98, 20)
        g.beginPath()
        g.arc(x1 - 80, y1 - 80, 32, 0, Math.PI * 2)
        g.stroke()
      }
    }
  }
  g.font = '22px sans-serif'
  rooms.forEach(([x0, y0, x1, y1], i) => g.fillText(['Living', 'Kitchen', 'Bed', 'Bath', 'Hall', 'Office', 'Room'][i % 7], (x0 + x1) / 2 - 30, (y0 + y1) / 2))
  g.lineWidth = 1.5
  const left = Math.min(...rooms.map(r => r[0])), right = Math.max(...rooms.map(r => r[2]))
  g.beginPath()
  g.moveTo(left, 70)
  g.lineTo(right, 70)
  g.moveTo(left, 60)
  g.lineTo(left, 80)
  g.moveTo(right, 60)
  g.lineTo(right, 80)
  g.stroke()
  g.fillText(`${((right - left) / 80).toFixed(2)} m`, (left + right) / 2 - 30, 58)
  if (look.noise) {
    const image = g.getImageData(0, 0, W, H)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4
        const change = (random() - 0.5) * 36 - (x / W) * 26
        for (let c = 0; c < 3; c++) image.data[i + c] += change
      }
    }
    g.putImageData(image, 0, 0)
  }
  return { canvas, widthM: 15, rooms: rooms.map(([x0, y0, x1, y1]) => ({ x: (x0 + x1) / 2 / W, y: (y0 + y1) / 2 / H, width: (x1 - x0 - t) / W, height: (y1 - y0 - t) / H })) }
}

/**
 * How well detected rooms match the drawn ones: 1 when each drawn room is one region of about its size and nothing else
 * was found. Runs in the page too.
 */
export function sampleAccuracy(drawn, detected) {
  const used = new Set()
  let matched = 0
  for (const room of drawn) {
    const index = detected.findIndex((found, i) => {
      if (used.has(i)) return false
      const overlapX = Math.min(found.x + found.width, room.x + room.width / 2) - Math.max(found.x, room.x - room.width / 2)
      const overlapY = Math.min(found.y + found.height, room.y + room.height / 2) - Math.max(found.y, room.y - room.height / 2)
      if (overlapX <= 0 || overlapY <= 0) return false
      const common = overlapX * overlapY
      return common / (found.width * found.height + room.width * room.height - common) > 0.75
    })
    if (index >= 0) {
      used.add(index)
      matched++
    }
  }
  return matched / Math.max(drawn.length, detected.length, 1)
}

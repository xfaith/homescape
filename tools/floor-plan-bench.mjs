/*
 * How well floor plans are detected, on plans with known answers (docs/floor-plan-workspace.md). `npm run dev` must be
 * running first.
 *
 *   npm run bench:floor-plan                          the tuning group (40 plans)
 *   npm run bench:floor-plan -- --set test            the test group: only to confirm a finished change
 *   npm run bench:floor-plan -- --plans <folder>      your own plans (see below)
 *   --count 100        more plans            --save a.json       keeps the result
 *   --compare a.json   what changed          --sheets <folder>   draws what was found (not for the test group)
 *   --rules            door directions by the rules only, without reading the drawn symbols
 *   --look gray        only plans whose look contains this       --color   uses the wall color that is known for the plan
 *
 * A plan of your own is an image with a JSON file next to it, marked in image pixels:
 *   { "image": "flat.png", "widthM": 12.4, "size": [1600, 1200], "rooms": [[[x, y], [x, y], ...], ...],
 *     "doors": [[x, y], ...], "windows": [[x, y], ...], "either": [[x, y], ...], "wall": "#8b8f96" }
 * "either" marks openings that may be found as a door or a window. "wall" is optional.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { chromium } from 'playwright'
import { DEFAULT_COUNT, drawRandomPlan, markedPlan, scorePlan, SETS } from './floor-plan-set.mjs'

const BASE = process.env.HOMESCAPE_URL ?? 'http://localhost:5190/'
const args = process.argv.slice(2)
const option = name => {
  const at = args.indexOf(`--${name}`)
  return at < 0 ? undefined : args[at + 1]
}
const set = option('set') ?? 'tune', folder = option('plans'), sheets = option('sheets'), look = option('look')
const count = Number(option('count') ?? DEFAULT_COUNT), useColor = args.includes('--color'), rules = args.includes('--rules')
if (!(set in SETS) || !(count > 0)) throw new Error(`--set is one of ${Object.keys(SETS).join(', ')}, and --count is a number`)
// A look at the images of the test group would turn it into a second tuning group
if (sheets && set === 'test' && !folder) throw new Error('The images of the test group are not shown: use the tuning group to find out what goes wrong.')
if (sheets) mkdirSync(sheets, { recursive: true })

const jobs = folder
  ? readdirSync(folder).filter(file => file.endsWith('.json')).map(file => {
    const marks = JSON.parse(readFileSync(join(folder, file), 'utf8'))
    const image = join(folder, basename(marks.image))
    if (!existsSync(image)) throw new Error(`${file}: ${marks.image} is missing`)
    return { name: file.replace(/\.json$/, ''), marks, image: readFileSync(image).toString('base64') }
  })
  : Array.from({ length: count }, (_, index) => ({ name: String(SETS[set] + index), seed: SETS[set] + index }))

const browser = await chromium.launch({ channel: process.env.SHOT_CHANNEL ?? 'chrome' })
const page = await browser.newPage()
await page.goto(BASE)
await page.waitForSelector('body[data-ready="1"]')
const results = []
for (const job of jobs) {
  const result = await page.evaluate(async ({ job, sources, look, useColor, rules, sheet }) => {
    const run = source => new Function(`return ${source}`)()
    const detection = await import('/src/model/floorPlanDetection.ts'), auto = await import('/src/model/floorPlanAuto.ts')
    const importer = await import('/src/model/floorPlanImport.ts'), regions = await import('/src/model/floorPlanRegions.ts')
    const doorSymbols = await import('/src/model/floorPlanDoors.ts')
    const reference = await import('/src/model/referencePlan.ts'), coordinates = await import('/src/model/floorPlanCoordinates.ts')
    let truth, canvas, widthM
    if (job.marks) {
      canvas = (await reference.decodeReference(new Blob([Uint8Array.from(atob(job.image), c => c.charCodeAt(0))]))).canvas
      widthM = job.marks.widthM
      truth = { ...run(sources.marked)(job.marks), look: 'own', details: '', wall: job.marks.wall }
    } else {
      const drawn = run(sources.draw)(job.seed)
      ;({ canvas, widthM } = drawn)
      truth = drawn
    }
    if (look && !truth.look.includes(look)) return null
    const aspect = canvas.width / canvas.height
    const plan = { image: canvas, width: widthM, aspect, x: 0, z: 0, rotation: 0 }
    const input = detection.readDetectionInput(plan)
    const color = useColor && truth.wall ? { wallHex: truth.wall } : {}
    const tried = Object.entries(detection.DETECTION_PRESETS).map(([preset, options]) => {
      const found = detection.detectPixels(input, { ...options, ...color })
      return { preset, result: found, measures: auto.measureDetection(found) }
    })
    const symbols = rules ? undefined : doorSymbols.doorSymbolReader(input)
    /** Where a hinged door has its hinge and opens to, as directions in the image (nothing is turned here) */
    const swingOf = ({ kind, variant, rot, hinge, swing }) => {
      if (kind !== 'door' || variant) return {}
      const left = hinge === 'right' ? -1 : 1, inward = swing === 'out' ? -1 : 1
      return { toHinge: [-Math.cos(rot) * left, Math.sin(rot) * left], toOpen: [Math.sin(rot) * inward, Math.cos(rot) * inward] }
    }
    const score = found => {
      const made = found.rooms.length ? importer.buildFloorPlanImport(plan, found.rooms, new ImageData(found.mask, found.width, found.height), { doors: true, windows: true, adaptiveDoorWidths: true, cleanGeometry: true, symbols }).items : []
      return run(sources.score)(truth, found.rooms.map(room => regions.regionRuns(room.regionPath)), made.map(item => ({ kind: item.kind, ...swingOf(item), ...coordinates.worldToImage(plan, item) })), widthM, aspect)
    }
    const ranked = auto.rankDetections(tried)
    const nothing = { rooms: { right: 0, of: truth.rooms, extra: 0, overlap: 0 }, doors: { right: 0, wrong: 0, of: truth.doors.length }, windows: { right: 0, wrong: 0, of: truth.windows.length } }
    const first = ranked[0]
    // The best of the results the user can choose from
    const choices = ranked.map(entry => score(entry.result).rooms.right)
    let image = ''
    if (sheet) {
      const W = 700, H = Math.round(W / aspect), out = document.createElement('canvas')
      out.width = W * 2
      out.height = H
      const g = out.getContext('2d')
      g.drawImage(canvas, 0, 0, W, H)
      // Faded, so colored floors do not look like detected rooms
      g.fillStyle = '#fff'
      g.fillRect(W, 0, W, H)
      g.globalAlpha = 0.25
      g.drawImage(canvas, W, 0, W, H)
      g.globalAlpha = 1
      if (first) {
        const mask = document.createElement('canvas')
        mask.width = first.result.width
        mask.height = first.result.height
        mask.getContext('2d').putImageData(new ImageData(first.result.mask, mask.width, mask.height), 0, 0)
        g.drawImage(mask, W, 0, W, H)
        first.result.rooms.forEach((room, index) => {
          g.save()
          g.translate(W, 0)
          g.scale(W / 1000, H / 1000)
          g.fillStyle = `hsla(${index * 67 % 360}, 75%, 50%, .5)`
          g.fill(new Path2D(room.regionPath))
          g.restore()
        })
      }
      for (const [list, style] of [[truth.doors, '#f97316'], [truth.windows, '#2563eb']]) {
        g.strokeStyle = style
        g.lineWidth = 2
        for (const [x, y] of list) g.strokeRect(x * W - 6, y * H - 6, 12, 12)
      }
      image = out.toDataURL('image/jpeg', 0.8).split(',')[1]
    }
    return { look: truth.look, details: truth.details, preset: first?.preset ?? 'none', bestChoice: Math.max(0, ...choices), image, ...(first ? score(first.result) : nothing) }
  }, { job, look, useColor, rules, sheet: Boolean(sheets), sources: { draw: drawRandomPlan.toString(), score: scorePlan.toString(), marked: markedPlan.toString() } })
  if (!result) continue
  const { image, ...entry } = result
  if (sheets) writeFileSync(join(sheets, `${job.name}.jpg`), Buffer.from(image, 'base64'))
  results.push({ name: job.name, ...entry })
}
await browser.close()

const summary = list => {
  const sum = pick => list.reduce((total, entry) => total + pick(entry), 0)
  const share = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '-')
  const opening = kind => `${kind} ${sum(e => e[kind].right)}/${sum(e => e[kind].of)} (${share(sum(e => e[kind].right), sum(e => e[kind].of))}) +${sum(e => e[kind].wrong)} wrong`
  const swing = pick => sum(e => (e.doors.swing ? pick(e.doors.swing) : 0)), drawn = swing(s => s.of)
  const directions = drawn ? ` | directions ${swing(s => s.both)}/${drawn} (${share(swing(s => s.both), drawn)}; hinge ${share(swing(s => s.hinge), drawn)}, side ${share(swing(s => s.side), drawn)})` : ''
  return `${String(list.length).padStart(3)} plans | rooms ${sum(e => e.rooms.right)}/${sum(e => e.rooms.of)} (${share(sum(e => e.rooms.right), sum(e => e.rooms.of))}) +${sum(e => e.rooms.extra)} extra, overlap ${(sum(e => e.rooms.overlap) / Math.max(1, list.length)).toFixed(3)}, best choice ${share(sum(e => e.bestChoice), sum(e => e.rooms.of))} | ${opening('doors')} | ${opening('windows')}${directions}`
}
// Single plans of the test group stay unnamed, for the same reason as its images
if (folder || set === 'tune') for (const e of results) console.log(`${e.name.padEnd(8)} ${e.look.padEnd(15)} ${e.preset.padEnd(9)} rooms ${e.rooms.right}/${e.rooms.of} +${e.rooms.extra}  doors ${e.doors.right}/${e.doors.of} +${e.doors.wrong}  windows ${e.windows.right}/${e.windows.of} +${e.windows.wrong}  (${e.details})`)
console.log('')
for (const name of [...new Set(results.map(e => e.look))].sort()) console.log(`${name.padEnd(15)} ${summary(results.filter(e => e.look === name))}`)
console.log(`${'ALL'.padEnd(15)} ${summary(results)}`)

const key = { set: folder ? `own: ${basename(folder)}` : set, look: look ?? '', color: useColor, rules }
if (option('save')) writeFileSync(option('save'), JSON.stringify({ key, results }, null, 1))
if (option('compare')) {
  const before = JSON.parse(readFileSync(option('compare'), 'utf8'))
  if (before.key.set !== key.set) throw new Error(`${option('compare')} is from another group (${before.key.set})`)
  const names = new Set(results.map(e => e.name))
  const old = before.results.filter(e => names.has(e.name))
  console.log(`${'BEFORE'.padEnd(15)} ${summary(old)}`)
  const points = e => e.rooms.right - e.rooms.extra * 0.5 + (e.doors.right - e.doors.wrong + e.windows.right - e.windows.wrong) * 0.25
  const changes = results.map(e => ({ e, was: old.find(o => o.name === e.name) })).filter(({ was }) => was)
  console.log(`better: ${changes.filter(({ e, was }) => points(e) > points(was)).length}, worse: ${changes.filter(({ e, was }) => points(e) < points(was)).length}, same: ${changes.filter(({ e, was }) => points(e) === points(was)).length}`)
}

// Coordinate regression checks for the 2D workspace. `npm run dev` must be running first.
import { chromium } from 'playwright'

const BASE = process.env.HOMESCAPE_URL ?? 'http://localhost:5190/'
let failures = 0
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
const page = await browser.newPage()
await page.goto(BASE)

const results = await page.evaluate(async () => {
  const m = await import('/src/model/floorPlanCoordinates.ts')
  const importer = await import('/src/model/floorPlanImport.ts')
  const review = await import('/src/model/floorPlanReview.ts')
  const detection = await import('/src/model/floorPlanDetection.ts')
  const editor = await import('/src/model/floorPlanEditor.ts')
  const referencePlan = await import('/src/model/referencePlan.ts')
  const units = await import('/src/model/units.ts')
  const calibration = await import('/src/model/floorPlanCalibration.ts')
  const near = (a, b, epsilon = 1e-9) => Math.abs(a - b) <= epsilon
  const checks = []
  const check = (condition, name) => checks.push({ condition, name })
  for (const rotation of [0, 90, 180, 270]) {
    const plan = { width: 12, aspect: 1.5, x: 4, z: -3, rotation }
    const center = m.imageToWorld(plan, { x: 0.5, y: 0.5 })
    check(near(center.x, plan.x) && near(center.z, plan.z), `${rotation} degrees: image center maps to world center`)
    for (const point of [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }, { x: 0.23, y: 0.81 }]) {
      const roundTrip = m.worldToImage(plan, m.imageToWorld(plan, point))
      check(near(roundTrip.x, point.x) && near(roundTrip.y, point.y), `${rotation} degrees: image/world transform round trips ${point.x},${point.y}`)
    }
  }
  const image = { width: 1000, height: 625 }
  const fit = m.fitFloorPlan({ width: 800, height: 600 }, image, 20)
  check(fit.x >= 19.999 && fit.y >= 19.999 && fit.x + image.width * fit.scale <= 780.001 && fit.y + image.height * fit.scale <= 580.001, 'fit-to-view contains the full image')
  const cursor = { x: 317, y: 244 }
  const before = m.viewportToImage(cursor, fit, image)
  const zoomed = m.zoomFloorPlanAt(fit, cursor, fit.scale * 2.4)
  const after = m.viewportToImage(cursor, zoomed, image)
  check(near(before.x, after.x) && near(before.y, after.y), 'cursor-centered zoom preserves the image point under the cursor')
  const panned = { ...zoomed, x: zoomed.x + 123, y: zoomed.y - 47 }
  const source = { x: 0.37, y: 0.62 }
  const screen = m.imageToViewport(source, panned, image)
  const inverse = m.viewportToImage(screen, panned, image)
  check(near(source.x, inverse.x) && near(source.y, inverse.y), 'viewport pan/zoom transforms round trip')
  const rooms = [
    { id: 'corner', name: 'Corner', x: 0, z: 0, w: 2, d: 2, floor: 'wood' },
    { id: 'east', name: 'East', x: 2, z: 0, w: 2, d: 2, floor: 'wood' },
    { id: 'south', name: 'South', x: 0, z: 2, w: 2, d: 2, floor: 'wood' },
  ]
  const clusteredDoors = [
    { id: 'east-door', kind: 'door', x: 1.79, z: 1, rot: -Math.PI / 2, swing: 'in' },
    { id: 'south-door', kind: 'door', x: 1, z: 1.79, rot: Math.PI, swing: 'in' },
  ]
  const fittedDoors = importer.fitDoorSwingCombination(rooms, [], clusteredDoors)
  check(Boolean(fittedDoors?.length === 2 && fittedDoors.some(door => door.swing === 'out')), 'clustered doors search in/out swing combinations instead of rejecting the later door')
  if (fittedDoors) {
    const preview = { rooms, items: fittedDoors, skippedOpenings: 0 }
    const edited = review.updateGeneratedDoor(preview, fittedDoors[0].id, { hinge: 'right' })
    check(edited.ok && edited.preview.items.find(item => item.id === fittedDoors[0].id)?.hinge === 'right', 'generated door properties update immutably through native validation')
    const invalid = review.updateGeneratedDoor(preview, fittedDoors[0].id, { len: 9 })
    check(!invalid.ok && preview.items[0].len == null, 'invalid generated door width is rejected without mutating the preview')
    check(!review.validateFloorPlanImport(preview).some(issue => issue.severity === 'error'), 'valid generated doors pass the readiness validator')
  }
  const overlapPreview = { rooms: [...rooms, { ...rooms[0], id: 'overlap' }], items: [], skippedOpenings: 0 }
  check(review.validateFloorPlanImport(overlapPreview).some(issue => issue.code === 'room-overlap' && issue.severity === 'error'), 'readiness validator blocks overlapping generated rooms')
  const shortWallPreview = { rooms: [{ id: 'small-a', name: 'A', x: 0, z: 0, w: 1, d: 1, floor: 'wood' }, { id: 'small-b', name: 'B', x: 1, z: 0, w: 1, d: 1, floor: 'wood' }], items: [], skippedOpenings: 0 }
  check(review.validateFloorPlanImport(shortWallPreview).some(issue => issue.code === 'short-shared-wall'), 'readiness warns when a shared wall is shorter than a standard indoor door wall')
  const outdoorCanvas = document.createElement('canvas')
  outdoorCanvas.width = 800
  outdoorCanvas.height = 600
  const outdoorContext = outdoorCanvas.getContext('2d')
  outdoorContext.fillStyle = '#fff'
  outdoorContext.fillRect(0, 0, outdoorCanvas.width, outdoorCanvas.height)
  const outdoorPlan = { image: outdoorCanvas, width: 10, aspect: 4 / 3, x: 0, z: 0, rotation: 0 }
  const outdoorEdits = [
    { tool: 'outdoor', from: { x: .2, y: .2 }, to: { x: .6, y: .2 }, thicknessM: .15 },
    { tool: 'outdoor', from: { x: .6, y: .2 }, to: { x: .6, y: .6 }, thicknessM: .15 },
    { tool: 'outdoor', from: { x: .6, y: .6 }, to: { x: .2, y: .6 }, thicknessM: .15 },
    { tool: 'outdoor', from: { x: .2, y: .6 }, to: { x: .2, y: .2 }, thicknessM: .15 },
  ]
  const outdoorDetection = detection.detectFloorPlan(outdoorPlan, detection.DETECTION_PRESETS.simple, outdoorEdits)
  check(outdoorDetection.rooms.some(room => room.spaceType === 'patio'), 'closed outdoor boundaries create a roofless patio-classified region')

  // Guards: a zero or broken size never produces Infinity or NaN
  check(Number.isFinite(m.referenceDepth({ width: 10, aspect: 0 })) && Number.isFinite(m.fitFloorPlan({ width: 800, height: 600 }, { width: 0, height: 0 }).scale), 'zero aspect and zero image sizes stay finite')
  check(Number.isFinite(m.zoomFloorPlanAt({ x: 0, y: 0, scale: 0 }, { x: 10, y: 10 }, 2).x), 'zooming from a zero scale stays finite')

  // Image header sizes are read without decoding, so oversized images can be refused up front
  const headerCanvas = document.createElement('canvas')
  headerCanvas.width = 321
  headerCanvas.height = 123
  const bytesOf = async type => new Uint8Array(await (await new Promise(resolve => headerCanvas.toBlob(resolve, type, .8))).arrayBuffer())
  const png = referencePlan.imageHeaderSize(await bytesOf('image/png')), jpeg = referencePlan.imageHeaderSize(await bytesOf('image/jpeg'))
  check(png?.width === 321 && png?.height === 123 && jpeg?.width === 321 && jpeg?.height === 123, 'PNG and JPEG pixel sizes are read from the file header')
  check(referencePlan.imageHeaderSize(new Uint8Array([1, 2, 3, 4])) === null, 'unknown files have no header size')

  // Outdoor names in several languages; ASCII word edges would miss accented words
  const spaces = [['Jardín', 'garden'], ['Bahçe', 'garden'], ['Back balcony', 'patio'], ['Terraza', 'patio'], ['Rasen', 'lawn'], ['Living room', 'indoor'], ['Gardener office', 'indoor']]
  check(spaces.every(([name, type]) => detection.inferredSpaceType(name) === type), 'outdoor spaces are recognized from names in several languages')

  // Recalibration keeps corrections and only rescales metres
  const scaled = editor.rescaleDetectedRooms([{ id: 1, widthM: 2, depthM: 3, area: 6 }], { width: 10, aspect: 1 }, { width: 20, aspect: 1 })
  check(scaled[0].widthM === 4 && scaled[0].depthM === 6 && scaled[0].area === 24, 'recalibration rescales detected room sizes')
  const reshaped = editor.rescaleDetectedRooms([{ id: 1, widthM: 2, depthM: 3, area: 6 }], { width: 10, aspect: 1 }, { width: 10, aspect: .5 })
  check(reshaped[0].widthM === 2 && reshaped[0].depthM === 6 && reshaped[0].area === 12, 'correcting a stretched image rescales only the depth of detected rooms')
  const room = { id: 1, widthM: 2, depthM: 3, area: 6 }, edit = { tool: 'wall', from: { x: 0, y: 0 }, to: { x: 1, y: 0 }, thicknessM: .2 }
  const session = { ...editor.createFloorPlanEditorSession(), rooms: [room], edits: [edit], history: [{ rooms: [room], edits: [edit], wallMask: '', roomEdits: false, detectedScale: null }] }
  const moved = editor.rescaleSession(session, { width: 10, aspect: 1 }, { width: 20, aspect: 1 })
  check(near(moved.edits[0].thicknessM, .4) && near(moved.history[0].edits[0].thicknessM, .4) && moved.history[0].rooms[0].widthM === 4 && edit.thicknessM === .2, 'recalibration keeps painted strokes the same thickness on the image, undo steps included')

  // Lengths: a typed unit wins, a bare number uses the setting, unclear text is refused instead of guessed
  const ft = .3048, inch = .0254
  const lengths = [
    ["12' 6\"", 'metric', 12.5 * ft], ["12'6", 'imperial', 12.5 * ft], ["12'-6 1/2\"", 'imperial', 12 * ft + 6.5 * inch], ['12ft 6in', 'metric', 12.5 * ft], ['12 feet 6½ inches', 'metric', 12 * ft + 6.5 * inch],
    ['12′ 6″', 'metric', 12.5 * ft], ['12’ 6”', 'metric', 12.5 * ft], ["12' 6''", 'metric', 12.5 * ft], ['12.5 ft', 'metric', 12.5 * ft], ["12'", 'metric', 12 * ft], ['150 in', 'metric', 150 * inch], ['6 1/2"', 'metric', 6.5 * inch], ['½"', 'metric', .5 * inch],
    ['12.6', 'imperial', 12.6 * ft], ['12.6', 'metric', 12.6], ['3.81 m', 'imperial', 3.81], ['381cm', 'imperial', 3.81], ['3810 mm', 'imperial', 3.81], ['3,81', 'metric', 3.81], ['.5 m', 'metric', .5], [' 3.81 METERS ', 'imperial', 3.81],
  ]
  const wrong = lengths.filter(([text, system, metres]) => !near(units.parseLength(text, system) ?? NaN, metres, 1e-9))
  check(!wrong.length, `typed lengths are read in every supported format ${JSON.stringify(wrong)}`)
  const refused = ['', 'abc', '12 6', "12' 14\"", "12.5' 6\"", '1/0"', '-3 m', '0', '3 km', '1e3', '1,250.5', 'Infinity', '9'.repeat(60)].filter(text => units.parseLength(text, 'imperial') !== null)
  check(!refused.length, `unclear, negative and zero lengths are refused ${JSON.stringify(refused)}`)
  check(near(units.parseLength('-3.5 m', 'metric', true), -3.5) && units.parseLength('0', 'metric', true) === 0, 'positions may be negative or zero')
  check(units.formatLength(12.5 * ft, 'imperial') === "12' 6\"" && units.formatLength(12 * ft - .001, 'imperial') === "12' 0\"" && units.formatLength(6.5 * inch, 'imperial') === '6½"' && units.formatLength(.5 * inch, 'imperial') === '½"' && units.formatLength(-ft, 'imperial') === "-1' 0\"" && units.formatLength(0, 'imperial') === '0"', 'feet and inches round to half an inch and carry into the next foot')
  check(units.formatLength(3.81, 'metric') === '3.81 m' && units.formatArea(10, 'metric') === '10.00 m²' && units.formatArea(10, 'imperial') === '108 ft²' && units.formatThickness(.1, 'imperial') === '3.9"', 'lengths, areas and thicknesses are shown in the chosen units')
  const roundTrips = Array.from({ length: 400 }, (_, i) => i * inch / 2 + inch / 2).every(metres => near(units.parseLength(units.formatLength(metres, 'imperial'), 'metric'), metres, 1e-9))
  check(roundTrips, 'shown feet and inches can be typed back')
  check(units.regionUnits(['en', 'en-US']) === 'imperial' && units.regionUnits(['en-GB', 'en-US']) === 'metric' && units.regionUnits(['en', 'x']) === 'metric' && units.unitsOfHome('mi') === 'imperial' && units.unitsOfHome('km') === 'metric' && units.unitsOfHome(null) === null, 'automatic units follow Home Assistant or the region, never a bare language')

  // Scale from several lines, on an image twice as wide as it is high
  const scaleCanvas = document.createElement('canvas')
  scaleCanvas.width = 1000
  scaleCanvas.height = 500
  const scalePlan = { image: scaleCanvas, aspect: 2 }
  let lineId = 0
  const line = (x1, y1, x2, y2, distance) => ({ id: String(lineId++), a: { x: x1, y: y1 }, b: { x: x2, y: y2 }, distance })
  const solve = (...lines) => calibration.calibrate(scalePlan, lines)
  const single = solve(line(.1, .5, .9, .5, 8))
  check(single.ok && single.fit.width === 10 && single.fit.quality === 'single', 'one line sets the scale and is reported as unchecked')
  const pair = solve(line(.1, .5, .9, .5, 8), line(.5, 0, .5, 1, 5))
  check(pair.ok && pair.fit.width === 10 && pair.fit.quality === 'good' && pair.fit.maxError < 1e-9 && !pair.fit.stretch, 'matching horizontal and vertical lines agree on a wide image')
  const diagonal = solve(line(0, 0, 1, 1, Math.hypot(10, 5)))
  check(diagonal.ok && diagonal.fit.width === 10, 'diagonal lines use the image proportions')
  const weighted = solve(line(0, .2, 1, .2, 10), line(0, .4, .1, .4, 1.1))
  check(weighted.ok && Math.abs(weighted.fit.width - 10) < .02 && Math.abs(weighted.fit.errors[0]) < Math.abs(weighted.fit.errors[1]), 'longer lines weigh more')
  const typo = solve(line(0, .2, .8, .2, 8), line(0, .4, .7, .4, 7), line(0, .6, .6, .6, 9))
  check(typo.ok && typo.fit.quality === 'bad' && typo.fit.suspect === 2 && !typo.fit.stretch, 'one wrong length among three is pointed out')
  const stretched = solve(line(0, .2, .8, .2, 8), line(.5, 0, .5, 1, 5.5))
  check(stretched.ok && stretched.fit.stretch && near(stretched.fit.stretch.width, 10) && near(stretched.fit.stretch.aspect, 2 / 1.1, 1e-6) && stretched.fit.suspect === null, 'a stretched image is recognized with its real proportions')
  const fixedImage = calibration.reshapeImage(scaleCanvas, stretched.fit.stretch.aspect)
  const afterFix = calibration.calibrate({ image: fixedImage, aspect: stretched.fit.stretch.aspect }, [line(0, .2, .8, .2, 8), line(.5, 0, .5, 1, 5.5)])
  check(fixedImage.width === 1000 && fixedImage.height === 550 && afterFix.ok && afterFix.fit.maxError < 1e-6 && !afterFix.fit.stretch, 'the corrected image makes the same lines agree')
  const tall = calibration.reshapeImage(scaleCanvas, .25)
  check(Math.max(tall.width, tall.height) <= referencePlan.MAX_TEXTURE_SIZE, 'a corrected image stays within the texture limit')
  const unlikely = solve(line(0, .2, .8, .2, 8), line(.5, 0, .5, 1, 9))
  check(unlikely.ok && !unlikely.fit.stretch && unlikely.fit.quality === 'bad', 'an extreme difference is a wrong length, not a stretched image')
  const problems = [solve(), solve(line(.5, .5, .502, .5, 1)), solve(line(0, 0, 1, 0, null)), solve(line(0, 0, 1, 0, 8), line(0, 0, 1, 0, NaN)), solve(line(0, 0, .01, 0, 50)), solve(line(0, 0, 1, 0, .1))].map(entry => entry.ok ? 'ok' : entry.problem.code)
  check(problems.join() === 'no-lines,too-short,no-distance,no-distance,out-of-range,out-of-range', `every reason for not applying a scale is reported ${problems}`)
  const from = { x: .2, y: .2 }
  const soft = calibration.straighten(scalePlan, from, { x: .8, y: .22 }, false), free = calibration.straighten(scalePlan, from, { x: .8, y: .5 }, false), forced = calibration.straighten(scalePlan, from, { x: .8, y: .5 }, true)
  check(soft.y === .2 && free.y === .5 && forced.y === .2, 'nearly straight lines straighten, diagonal ones only with Shift')

  // A 2 m door candidate on a facade becomes a sliding glass door instead of being rejected
  const maskSize = 200
  const doorMask = new ImageData(maskSize, maskSize)
  for (let y = 19; y < 23; y++) for (let x = 60; x < 100; x++) doorMask.data.set([249, 115, 22, 255], (y * maskSize + x) * 4)
  const oneRoom = [{ id: 1, name: 'Living', x: .1, y: .1, width: .8, height: .8, widthM: 8, depthM: 8, area: 64, confidence: 1, regionPath: 'M100 100h800v800h-800Z', labelX: .5, labelY: .5 }]
  const slidingImport = importer.buildFloorPlanImport({ width: 10, aspect: 1, x: 0, z: 0, rotation: 0 }, oneRoom, doorMask, { doors: true, windows: false })
  const sliding = slidingImport.items.find(item => item.kind === 'door')
  check(sliding?.variant === 'sliding' && Math.abs((sliding.len ?? 0) - 2) < .11, 'wide exterior door candidates become sliding glass doors')

  // Many doors along one hall: the swing search stays local and finishes quickly
  const hall = [{ id: 'hall', name: 'Hall', x: 0, z: 0, w: 40, d: 2, floor: 'wood' }, ...Array.from({ length: 16 }, (_, i) => ({ id: `r${i}`, name: `R${i}`, x: i * 2.5, z: 2, w: 2.5, d: 3, floor: 'wood' }))]
  const many = Array.from({ length: 16 }, (_, i) => ({ id: `d${i}`, kind: 'door', x: i * 2.5 + 1.25, z: 2 - .21, rot: Math.PI, swing: 'in' }))
  const started = performance.now()
  importer.fitDoorSwingCombination(hall, [], many)
  check(performance.now() - started < 3000, 'door swing search is bounded on plans with many doors')
  return checks
})

for (const result of results) {
  if (!result.condition) failures += 1
  console.log(`${result.condition ? 'PASS' : 'FAIL'} ${result.name}`)
}

await page.waitForSelector('body[data-ready="1"]')
await page.evaluate(() => window.__homescape.setMode('edit'))
await page.waitForTimeout(300)
const upload = page.locator('input[type="file"][accept="image/png,image/jpeg"]')
const floorPlanPng = await page.evaluate(() => {
  const canvas = document.createElement('canvas')
  canvas.width = 800
  canvas.height = 600
  const context = canvas.getContext('2d')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, 800, 600)
  context.strokeStyle = '#111'
  context.lineWidth = 18
  context.lineCap = 'square'
  context.strokeRect(45, 45, 710, 510)
  context.beginPath()
  context.moveTo(400, 45)
  context.lineTo(400, 555)
  context.moveTo(45, 300)
  context.lineTo(755, 300)
  context.stroke()
  return canvas.toDataURL('image/png').split(',')[1]
})
await upload.setInputFiles({ name: 'synthetic-floor-plan.png', mimeType: 'image/png', buffer: Buffer.from(floorPlanPng, 'base64') })
const report = (condition, name) => {
  console.log(`${condition ? 'PASS' : 'FAIL'} ${name}`)
  if (!condition) failures += 1
}
const scaleCard = page.locator('[data-scale-source]')
const scaleSource = () => scaleCard.getAttribute('data-scale-source')
const detectionButton = page.getByRole('button', { name: 'Automatic room detection' })
await scaleCard.waitFor()
report(await scaleSource() === 'none' && await detectionButton.isDisabled(), 'detection waits until a scale is chosen')
await page.locator('[data-scale-estimate]').click()
report(await scaleSource() === 'estimated' && await detectionButton.isEnabled(), 'an estimated scale is an explicit choice')
// Headless Chrome reports en-US, so automatic units are feet and inches
const widthField = page.locator('#reference-width')
const automatic = await widthField.inputValue()
await scaleCard.locator('[data-unit-choice="metric"]').click()
const metric = await widthField.inputValue()
report(automatic === `32' 9½"` && metric === '10.00 m' && await scaleSource() === 'estimated', `changing units only changes how lengths are shown (${automatic}, ${metric})`)
await widthField.fill('1')
const whileTyping = await page.evaluate(() => document.querySelector('[data-scale-source]').getAttribute('data-scale-source'))
await widthField.fill('12')
await widthField.press('Enter')
report(whileTyping === 'estimated' && await scaleSource() === 'typed' && await widthField.inputValue() === '12.00 m', 'the reference width is applied on Enter, not while typing')
await widthField.fill('500')
await widthField.press('Enter')
const widthRefused = await widthField.getAttribute('aria-invalid') === 'true'
await widthField.press('Escape')
report(widthRefused && await widthField.inputValue() === '12.00 m', 'an impossible width is refused with a reason and Esc restores the old one')

const calibrateButton = page.getByRole('button', { name: 'Calibrate scale' })
const calibrationSurface = page.locator('[data-calibration]')
const scaleStatus = page.locator('[data-calibration-status]')
const statusCode = () => scaleStatus.getAttribute('data-calibration-status')
const applyScale = page.getByRole('button', { name: 'Apply scale' })
const calibrationPoint = async (x, y) => {
  const rect = await page.locator('[data-calibration-overlay]').boundingBox()
  return [rect.x + rect.width * x, rect.y + rect.height * y]
}
const dragLine = async (x1, y1, x2, y2) => {
  await page.mouse.move(...await calibrationPoint(x1, y1))
  await page.mouse.down()
  await page.mouse.move(...await calibrationPoint(x2, y2), { steps: 6 })
  await page.mouse.up()
}
await calibrateButton.click()
await calibrationSurface.waitFor()
const surfaceBox = await page.locator('[data-calibration-viewport]').boundingBox()
report(surfaceBox.width > 450 && await page.getByRole('navigation', { name: 'Build bar' }).count() === 0, 'calibration opens on the large surface and hides the 3D toolbars')
report(await statusCode() === 'no-lines' && await applyScale.isDisabled(), 'a scale cannot be applied without a line, and the reason is shown')
await page.mouse.move(...await calibrationPoint(.3, .4))
const themes = await page.evaluate(async () => {
  const surface = document.querySelector('[data-calibration]'), aside = surface.querySelector('aside')
  const read = () => [getComputedStyle(surface).backgroundColor, getComputedStyle(surface).color, getComputedStyle(aside).backgroundColor]
  const wait = () => new Promise(resolve => setTimeout(resolve, 400))
  window.__homescape.setTheme('day'); await wait()
  const day = read()
  window.__homescape.setTheme('night'); await wait()
  const night = read()
  window.__homescape.setTheme('day'); await wait()
  return { day, night }
})
report(themes.day.every((color, i) => color !== themes.night[i]) && !themes.day[2].includes('rgba(0, 0, 0, 0)'), 'the large surface follows the day and night themes and its cards have a background')
report(await page.locator('[data-calibration-loupe]').isVisible(), 'a magnifier shows the point under the pointer')
const pageZoom = await page.evaluate(() => new Promise(resolve => {
  const node = document.querySelector('[data-calibration-viewport]')
  const event = new WheelEvent('wheel', { deltaY: -40, ctrlKey: true, bubbles: true, cancelable: true, clientX: 300, clientY: 300 })
  node.dispatchEvent(event)
  resolve(event.defaultPrevented)
}))
report(pageZoom, 'Ctrl plus the wheel zooms the plan, not the page')
await calibrationSurface.getByTitle('Fit to view').click()
await page.waitForTimeout(80)
// Two clicks make a line; Escape drops a first point without closing
await page.mouse.click(...await calibrationPoint(.1, .2))
await page.keyboard.press('Escape')
report(await calibrationSurface.isVisible() && await page.locator('[data-calibration-row]').count() === 0, 'Esc drops a started line without closing calibration')
await page.mouse.click(...await calibrationPoint(.1, .2))
await page.mouse.click(...await calibrationPoint(.9, .2))
const firstLength = page.locator('[data-calibration-row="1"] input')
await firstLength.waitFor()
await page.waitForTimeout(80)
report(await firstLength.evaluate(node => node === document.activeElement) && await statusCode() === 'no-distance', 'two clicks draw a line and move on to its length')
await page.keyboard.type(`26' 3"`)
const typedHint = await page.locator('[data-calibration-row="1"]').textContent()
report(await statusCode() === 'single' && typedHint.includes(`26' 3"`) && await applyScale.isEnabled(), 'feet and inches can be typed while meters are shown')
// The second line starts at the same corner: the first line's handle must not be grabbed
await page.locator('[data-calibration-add]').click()
report(await firstLength.inputValue() === '8.001 m', 'a typed length is shown in the chosen units afterwards')
await dragLine(.1, .2, .1, .8)
const secondLength = page.locator('[data-calibration-row="2"] input')
await secondLength.waitFor()
await secondLength.fill('4.5 m')
report(await statusCode() === 'good' && await page.locator('[data-calibration-error]').count() === 2, 'a second line from the same corner checks the first one')
await secondLength.fill('4.8')
report(await page.locator('[data-calibration-stretch]').isVisible(), 'different horizontal and vertical scales offer to correct the image')
await secondLength.fill('nonsense')
report(await statusCode() === 'no-distance' && await applyScale.isDisabled(), 'unreadable text never keeps the previous length')
await secondLength.fill('4.5')
await secondLength.press('Enter')
const end = page.locator('[data-calibration-line="2"] [data-calibration-end="b"]')
const endY = () => end.locator('circle').first().getAttribute('cy').then(Number)
const beforeNudge = await endY()
await end.focus()
await page.keyboard.press('ArrowDown')
const oneStep = await endY() - beforeNudge
await page.keyboard.press('Shift+ArrowDown')
const tenSteps = await endY() - beforeNudge - oneStep
report(Math.abs(oneStep - 1.25) < 1e-6 && Math.abs(tenSteps - 12.5) < 1e-6, 'arrow keys move an end by one image pixel, with Shift by ten')
const beforeDrag = await endY()
const handle = await end.locator('circle').nth(2).boundingBox()
await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
await page.mouse.down()
await page.mouse.move(...await calibrationPoint(.1, .8), { steps: 5 })
await page.mouse.up()
report(Math.abs(await endY() - beforeDrag) > 5 && await page.locator('[data-calibration-row]').count() === 2, 'an end can be dragged without drawing another line')
await page.keyboard.press('Escape')
await page.keyboard.press('Escape')
report(await calibrationSurface.isVisible(), 'Esc never throws away drawn lines')
await page.keyboard.press('Control+z')
await page.locator('[data-calibration-row="1"]').click({ position: { x: 12, y: 12 } })
await page.keyboard.press('Delete')
report(await page.locator('[data-calibration-row]').count() === 1, 'Delete removes the selected line')
await page.getByRole('button', { name: 'Cancel', exact: true }).click()
report(await calibrationSurface.count() === 0 && await scaleSource() === 'typed' && await widthField.inputValue() === '12.00 m', 'Cancel leaves the scale as it was')

// Apply a stretched result: proportions and width change together
await calibrateButton.click()
await calibrationSurface.waitFor()
await dragLine(.1, .2, .9, .2)
await page.locator('[data-calibration-row="1"] input').fill('8')
await page.locator('[data-calibration-add]').click()
await dragLine(.5, .1, .5, .9)
await page.locator('[data-calibration-row="2"] input').fill('6.6')
await page.getByRole('button', { name: 'Correct image and apply' }).click()
const correctedWidth = parseFloat(await widthField.inputValue())
report(await scaleSource() === 'measured' && Math.abs(correctedWidth - 10) < .1, `correcting the image applies its scale (${correctedWidth} m)`)
await calibrateButton.click()
await calibrationSurface.waitFor()
report(await statusCode() === 'good' && await page.locator('[data-calibration-row]').count() === 2 && await page.locator('[data-calibration-stretch]').count() === 0, 'saved measurements reopen and agree on the corrected image')
await page.keyboard.press('Escape')
report(await calibrationSurface.count() === 0, 'Esc closes calibration when nothing changed')

// The same file again is a new image without a scale
await upload.setInputFiles({ name: 'synthetic-floor-plan.png', mimeType: 'image/png', buffer: Buffer.from(floorPlanPng, 'base64') })
await page.locator('[data-scale-source="none"]').waitFor()
report(await detectionButton.isDisabled(), 'uploading an image again asks for its scale again')
await widthField.fill('10 m')
await widthField.press('Enter')
await page.getByRole('button', { name: 'Automatic room detection' }).click()
const workspace = page.locator('[data-floor-plan-workspace]')
await workspace.waitFor()
const workspaceOwnsTools = await page.getByRole('navigation', { name: 'Build bar' }).count() === 0 && await page.getByText('Manual corrections', { exact: true }).count() === 0
console.log(`${workspaceOwnsTools ? 'PASS' : 'FAIL'} 2D workspace suppresses duplicate 3D and sidebar correction controls`)
if (!workspaceOwnsTools) failures += 1
const pastBefore = await page.evaluate(() => {
  const state = window.__homescape.getState().layout
  state.setLayout(state.layout, state.unplaced)
  return window.__homescape.getState().layout.past.length
})
await page.keyboard.press('Control+z')
const pastAfter = await page.evaluate(() => window.__homescape.getState().layout.past.length)
const undoIsolated = pastBefore > 0 && pastAfter === pastBefore
console.log(`${undoIsolated ? 'PASS' : 'FAIL'} Ctrl+Z in the 2D workspace never undoes the hidden 3D plan`)
if (!undoIsolated) failures += 1
const settingsVisible = await page.getByText('Detection settings', { exact: false }).first().isVisible()
console.log(`${settingsVisible ? 'PASS' : 'FAIL'} detection settings remain in the sidebar`)
if (!settingsVisible) failures += 1
const overlay = page.locator('[data-floor-plan-overlay]')
await page.getByRole('button', { name: 'Detect rooms' }).click()
const detectedOpenings = page.getByText('Detected opening candidates:', { exact: false })
await detectedOpenings.waitFor()
console.log('PASS detected door, window and wall-opening counts are shown before 3D preview')
await page.getByTitle('Add wall').click()
const brush = page.locator('[data-floor-plan-brush]')
await brush.fill('0.35')
const brushChanged = await brush.inputValue() === '0.35'
console.log(`${brushChanged ? 'PASS' : 'FAIL'} correction brush width is adjustable in the 2D toolbar`)
if (!brushChanged) failures += 1
const outdoorToolVisible = await page.getByTitle('Outdoor boundary').isVisible()
console.log(`${outdoorToolVisible ? 'PASS' : 'FAIL'} 2D toolbar exposes an outdoor boundary tool beside wall tools`)
if (!outdoorToolVisible) failures += 1
await page.locator('[data-floor-plan-legend]').click()
const legendVisible = await page.getByText('Repaired wall gaps', { exact: true }).isVisible()
console.log(`${legendVisible ? 'PASS' : 'FAIL'} overlay legend is available in the 2D toolbar`)
if (!legendVisible) failures += 1
await page.locator('[data-floor-plan-legend]').click()
const overlayBox = await overlay.boundingBox()
await page.mouse.move(overlayBox.x + overlayBox.width * 0.3, overlayBox.y + overlayBox.height * 0.4)
await page.mouse.down()
await page.mouse.move(overlayBox.x + overlayBox.width * 0.7, overlayBox.y + overlayBox.height * 0.4, { steps: 8 })
await page.mouse.up()
// Detection after a correction runs asynchronously; the workspace shows a busy state meanwhile
const notBusy = () => page.waitForSelector('section[aria-label="2D floor plan workspace"][aria-busy="false"]')
await page.waitForTimeout(50)
await notBusy()
const undo = page.locator('section[aria-label="2D floor plan workspace"] button[title="Undo"]')
const correctionRecorded = await undo.isEnabled()
console.log(`${correctionRecorded ? 'PASS' : 'FAIL'} wall correction uses the detector and creates an undo snapshot`)
if (!correctionRecorded) failures += 1
await undo.click()
const undoRestored = await undo.isDisabled()
console.log(`${undoRestored ? 'PASS' : 'FAIL'} workspace undo restores the previous correction snapshot`)
if (!undoRestored) failures += 1
await page.getByTitle('Wall opening').click()
await page.mouse.move(overlayBox.x + overlayBox.width * 0.5, overlayBox.y + overlayBox.height * 0.35)
await page.mouse.down()
await page.mouse.move(overlayBox.x + overlayBox.width * 0.5, overlayBox.y + overlayBox.height * 0.45, { steps: 8 })
await page.mouse.up()
await page.waitForTimeout(50)
await notBusy()
// Scale changes after detection: the correction session stays and the result is marked until it is detected again
const outdated = page.locator('[data-scale-outdated]')
await widthField.fill('11')
await widthField.press('Enter')
await outdated.waitFor()
report(await undo.isEnabled() && await workspace.isVisible(), 'a new scale keeps the correction session and asks to detect again')
await calibrateButton.click()
await calibrationSurface.waitFor()
report(await workspace.count() === 0, 'calibration replaces the correction surface instead of stacking on it')
await page.keyboard.press('Escape')
await workspace.waitFor()
report(await outdated.isVisible() && await page.getByRole('navigation', { name: 'Build bar' }).count() === 0, 'closing calibration returns to the corrections with the notice still there')
await widthField.fill('10')
await widthField.press('Enter')
await outdated.waitFor({ state: 'detached' })
report(true, 'going back to the detected scale clears the notice')
const board = overlay.locator('..')
const beforeTransform = await board.getAttribute('style')
const box = await workspace.boundingBox()
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
await page.mouse.wheel(0, -480)
await page.waitForTimeout(100)
const afterTransform = await board.getAttribute('style')
const zoomed = beforeTransform !== afterTransform
console.log(`${zoomed ? 'PASS' : 'FAIL'} workspace wheel changes only the viewport transform`)
if (!zoomed) failures += 1
await page.getByRole('button', { name: 'Return to 3D' }).first().click()
const returned = await workspace.count() === 0
console.log(`${returned ? 'PASS' : 'FAIL'} Return to 3D hides the workspace`)
if (!returned) failures += 1
await page.getByRole('button', { name: 'Open 2D workspace' }).click()
await workspace.waitFor()
const retained = await page.locator('section[aria-label="2D floor plan workspace"] button[title="Undo"]').isEnabled()
console.log(`${retained ? 'PASS' : 'FAIL'} correction session reopens with its undo history`)
if (!retained) failures += 1
const originalLevel = await page.evaluate(() => {
  const state = window.__homescape.getState().layout
  const id = state.levelId
  state.addLevel({})
  return id
})
await page.waitForTimeout(200)
const released = await workspace.count() === 0 && await page.getByRole('navigation', { name: 'Build bar' }).isVisible()
console.log(`${released ? 'PASS' : 'FAIL'} switching floors releases the workspace and restores the 3D toolbars`)
if (!released) failures += 1
await page.evaluate(id => {
  const state = window.__homescape.getState().layout
  const added = state.levelId
  state.setLevel(id)
  if (added !== id) state.deleteLevel(added)
}, originalLevel)
await workspace.waitFor()
const detectedRoomDetails = page.locator('details').filter({ hasText: 'Detected rooms:' })
await detectedRoomDetails.locator('summary').click()
await detectedRoomDetails.getByRole('button').first().click()
await page.getByLabel('Type', { exact: true }).selectOption('lawn')
const outdoorSelected = await page.getByLabel('Type', { exact: true }).inputValue() === 'lawn'
console.log(`${outdoorSelected ? 'PASS' : 'FAIL'} detected room can be classified as a roofless outdoor space`)
if (!outdoorSelected) failures += 1
await page.evaluate(() => {
  // Always mutate through the app's test hook. Importing a store after HMR can
  // create a second zustand instance that the rendered application never sees.
  const state = window.__homescape.getState().layout
  const level = state.layout.levels.find(item => item.id === state.levelId) ?? state.layout.levels[0]
  state.setLayout({ ...state.layout, levels: state.layout.levels.map(item => item.id === level.id ? { ...item, rooms: [], items: [] } : item) }, state.unplaced)
  state.setLevel(level.id)
})
await page.getByRole('button', { name: 'Preview 3D floor plan' }).click()
await page.getByRole('button', { name: 'Generate 3D floor plan' }).waitFor()
const movablePreview = page.locator('[data-generated-preview-viewport]')
await movablePreview.waitFor()
const previewDialog = page.locator('section[aria-label="Generated room geometry preview"]')
await previewDialog.getByRole('button', { name: 'Corrected detection' }).click()
const correctedLayerSelected = await previewDialog.getByRole('button', { name: 'Corrected detection' }).getAttribute('aria-pressed') === 'true'
await previewDialog.getByRole('button', { name: 'Compare' }).click()
const compareLayerSelected = await previewDialog.getByRole('button', { name: 'Compare' }).getAttribute('aria-pressed') === 'true'
console.log(`${correctedLayerSelected && compareLayerSelected ? 'PASS' : 'FAIL'} preview switches between corrected detection and aligned comparison layers`)
if (!correctedLayerSelected || !compareLayerSelected) failures += 1
const previewContainsGeometry = await previewDialog.locator('[data-generated-geometry]').evaluate(svg => {
  const box = svg.getBBox(), view = svg.viewBox.baseVal
  return box.x >= view.x - 10 && box.y >= view.y - 10 && box.x + box.width <= view.x + view.width + 10 && box.y + box.height <= view.y + view.height + 10
})
console.log(`${previewContainsGeometry ? 'PASS' : 'FAIL'} generated geometry viewBox contains the complete floor plan`)
if (!previewContainsGeometry) failures += 1
await previewDialog.getByTitle('Zoom in').click()
const previewZoomed = await previewDialog.getByText('125%', { exact: true }).isVisible()
const previewBox = await movablePreview.boundingBox()
await page.mouse.move(previewBox.x + previewBox.width * .65, previewBox.y + previewBox.height * .65)
await page.mouse.down()
await page.mouse.move(previewBox.x + previewBox.width * .35, previewBox.y + previewBox.height * .35, { steps: 6 })
await page.mouse.up()
const previewPanned = await movablePreview.evaluate(node => node.scrollLeft > 0 || node.scrollTop > 0)
console.log(`${previewZoomed && previewPanned ? 'PASS' : 'FAIL'} generated geometry preview automatically opens and supports zoom plus drag-to-pan`)
if (!previewZoomed || !previewPanned) failures += 1
await previewDialog.getByTitle('Fit to view').click()
await previewDialog.getByTitle('Zoom out').click()
const previewZoomsOut = await previewDialog.getByText('80%', { exact: true }).isVisible()
console.log(`${previewZoomsOut ? 'PASS' : 'FAIL'} generated geometry preview can zoom below 100 percent`)
if (!previewZoomsOut) failures += 1
// SVG groups are not consistently considered "visible" by Playwright even
// when their stroked child is on screen. Exercise the keyboard selection path.
await previewDialog.locator('[data-generated-door]').first().evaluate(element => element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
const doorEditor = page.locator('[data-generated-door-editor]')
await doorEditor.waitFor()
const doorSelectable = await doorEditor.locator('[data-generated-door-width]').isVisible()
console.log(`${doorSelectable ? 'PASS' : 'FAIL'} generated doors are selectable and expose type, width, hinge or direction controls`)
if (!doorSelectable) failures += 1
const readiness = page.locator('[data-floor-plan-readiness]')
const readinessVisible = await readiness.isVisible()
const generationEnabled = await page.getByRole('button', { name: 'Generate 3D floor plan' }).isEnabled()
console.log(`${readinessVisible && generationEnabled ? 'PASS' : 'FAIL'} readiness report is shown and permits structurally valid generation`)
if (!readinessVisible || !generationEnabled) failures += 1
await previewDialog.getByTitle('Cancel preview').click()
await page.getByRole('button', { name: 'Generate 3D floor plan' }).click()
const generated = await page.evaluate(async () => {
  const state = window.__homescape.getState().layout
  const level = state.layout.levels.find(item => item.id === state.levelId)
  const reference = await import('/src/model/referencePlan.ts')
  const camera = await import('/src/scene/camera.ts')
  return {
    rooms: level.rooms.length,
    items: level.items.length,
    openings: level.items.filter(item => item.kind === 'door' && item.variant === 'opening').length,
    outdoor: level.rooms.filter(room => room.type === 'garden' && room.floor === 'grass').length,
    referenceVisible: Object.values(reference.useReferencePlan.getState().plans).some(plan => plan.visible),
    planView: camera.useView.getState().plan,
  }
})
const generatedRooms = generated.rooms > 0 && await workspace.count() === 0 && await page.getByRole('navigation', { name: 'Build bar' }).isVisible()
console.log(`${generatedRooms ? 'PASS' : 'FAIL'} corrected detection generates ${generated.rooms} native rooms and returns to 3D`)
if (!generatedRooms) failures += 1
await page.waitForTimeout(100)
const generatedMeshVisible = await page.evaluate(async () => {
  const state = window.__homescape.getState().layout
  const level = state.layout.levels.find(item => item.id === state.levelId)
  const room = level.rooms[0]
  if (!room) return false
  const hit = await window.__homescape.pick(room.x + room.w / 2, 8, room.z + room.d / 2, 0, -1, 0)
  return Boolean(hit)
})
console.log(`${generatedMeshVisible ? 'PASS' : 'FAIL'} generated 3D meshes render immediately without entering and leaving Walk`)
if (!generatedMeshVisible) failures += 1
const manualOpening = generated.openings > 0
console.log(`${manualOpening ? 'PASS' : 'FAIL'} manually drawn wall opening generates a native doorless opening`)
if (!manualOpening) failures += 1
const outdoorGenerated = generated.outdoor > 0
console.log(`${outdoorGenerated ? 'PASS' : 'FAIL'} outdoor classification generates native roofless garden geometry`)
if (!outdoorGenerated) failures += 1
const clean3d = !generated.referenceVisible && !generated.planView
console.log(`${clean3d ? 'PASS' : 'FAIL'} generation hides the reference image and restores the angled 3D camera`)
if (!clean3d) failures += 1

// Phone: touch input, and units that follow Home Assistant (a fake live source, never a real home)
const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'en-US' })
await phone.goto(BASE)
await phone.waitForSelector('body[data-ready="1"]')
await phone.evaluate(() => {
  window.__homescape.setMode('edit')
  // Phones show the edit card only on an empty floor, which is also the only place a plan can be generated
  window.__homescape.getState().layout.addLevel({})
})
const openSheet = phone.locator('#panel-open-sheet')
if (await openSheet.isVisible().catch(() => false)) await openSheet.tap()
await phone.locator('input[type="file"][accept="image/png,image/jpeg"]').setInputFiles({ name: 'phone-plan.png', mimeType: 'image/png', buffer: Buffer.from(floorPlanPng, 'base64') })
const phoneWidth = phone.locator('#reference-width')
await phoneWidth.waitFor()
const regional = await phoneWidth.inputValue()
await phone.evaluate(() => window.__homescape.fakeLive())
await phone.waitForFunction(() => document.querySelector('#reference-width')?.value === '10.00 m', null, { timeout: 5000 }).catch(() => {})
const fromHome = await phoneWidth.inputValue()
await phone.evaluate(() => window.__homescape.demo())
await phone.waitForFunction(() => document.querySelector('#reference-width')?.value !== '10.00 m', null, { timeout: 5000 }).catch(() => {})
report(regional.includes("'") && fromHome === '10.00 m' && await phoneWidth.inputValue() === regional, `automatic units follow Home Assistant and fall back to the region (${regional}, ${fromHome})`)
await phone.getByRole('button', { name: 'Calibrate scale' }).tap()
const phoneOverlay = phone.locator('[data-calibration-overlay]')
await phoneOverlay.waitFor()
await phone.waitForTimeout(150)
const phoneBox = await phoneOverlay.boundingBox()
const tap = (x, y) => phone.touchscreen.tap(phoneBox.x + phoneBox.width * x, phoneBox.y + phoneBox.height * y)
await tap(.1, .3)
await tap(.9, .3)
const phoneLength = phone.locator('[data-calibration-row="1"] input')
await phoneLength.waitFor()
report(!await phoneLength.evaluate(node => node === document.activeElement), 'on touch two taps draw a line without opening the keyboard')
await phoneLength.fill('8 m')
const phoneApply = phone.getByRole('button', { name: 'Apply scale' })
const reachable = await phoneApply.evaluate(node => {
  const rect = node.getBoundingClientRect()
  const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
  return rect.bottom <= innerHeight && rect.height >= 40 && (hit === node || node.contains(hit))
})
const overflow = await phone.evaluate(() => document.querySelector('[data-calibration]').scrollWidth > innerWidth)
report(reachable && !overflow, 'on a phone the list and Apply stay reachable, with no sideways scrolling')
await phoneApply.tap()
report(await phone.locator('[data-scale-source="measured"]').count() === 1, 'a scale can be set entirely by touch')

await browser.close()
if (failures) process.exit(1)

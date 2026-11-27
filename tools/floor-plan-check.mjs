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
  const scaled = editor.rescaleDetectedRooms([{ id: 1, widthM: 2, depthM: 3, area: 6 }], 10, 20)
  check(scaled[0].widthM === 4 && scaled[0].depthM === 6 && scaled[0].area === 24, 'recalibration rescales detected room sizes')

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
await page.getByRole('button', { name: 'Calibrate scale' }).click()
await page.getByTitle('Zoom in', { exact: true }).click()
const calibrationZoomed = await page.getByText('125%', { exact: true }).isVisible() && await page.locator('[data-calibration-viewport]').isVisible()
console.log(`${calibrationZoomed ? 'PASS' : 'FAIL'} scale calibration supports zoom with a scrollable precision viewport`)
if (!calibrationZoomed) failures += 1
await page.getByRole('button', { name: 'Cancel', exact: true }).click()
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

await browser.close()
if (failures) process.exit(1)

// Apartment mode regression test: the House / Apartment switch and the building floor in the edit card, one undo step,
// floor names from the building floor, no roof and no roof controls, the street that many floors below with the facade
// down to it, nobody waiting outside while away, arrivals inside the entrance, the walk shut in at the entrance door,
// the setting kept across a reload, and the plan's garden, road and what stands on them drawn down on the street (labels,
// lights, dragging, the placing ghost and street life with them) while the balcony stays with the flat. `npm run dev`
// must be running first. Run: npm run check:apartment
// Screenshots: shots/apartment-*.png
import { chromium } from 'playwright'
import { mkdirSync } from 'node:fs'

const BASE = process.env.HOMESCAPE_URL ?? 'http://localhost:5190/'

mkdirSync('shots', { recursive: true })
let failures = 0
const b = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
const p = await b.newPage({ viewport: { width: 1600, height: 900 }, locale: 'en-US' })
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
await p.goto(BASE)
await p.waitForFunction(() => Boolean(window.__homescape?.getState), null, { timeout: 60_000 })

const ok = (c, m) => {
  if (!c) failures += 1
  console.log(`${c ? 'PASS ' : 'FAIL '} ${m}`)
}
const H = (fn, arg) => p.evaluate(fn, arg)
const state = () => H(() => window.__homescape.getState().layout)
const apartment = () => H(() => window.__homescape.getState().layout.layout.apartment ?? null)
const settle = (ms = 700) => p.waitForTimeout(ms)
const FLOOR_H = 2.8
const tab = (text) => p.locator(`nav[aria-label="Build bar"] button:has-text("${text}")`).first()
/** Drag from a build bar card to a point in the scene; `during` runs before releasing */
const dragCard = async (text, to, during) => {
  const card = p.locator(`nav[aria-label="Build bar"] button:has(span:text-is("${text}"))`).first()
  await card.scrollIntoViewIfNeeded()
  const box = await card.boundingBox()
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await p.mouse.down()
  await p.mouse.move(to.x, to.y, { steps: 14 })
  await p.waitForTimeout(400)
  if (during) await during()
  await p.mouse.up()
  await p.waitForTimeout(500)
}

// A flat: living room with a balcony, a bedroom and a hall with the entrance door (on z = 7)
const plan = {
  version: 1,
  levels: [
    {
      id: 'lvl',
      name: '',
      elevation: 0,
      rooms: [
        { id: 'living', name: 'Living room', floor: 'wood', x: 0, z: 0, w: 6, d: 5 },
        { id: 'bed', name: 'Bedroom', floor: 'carpet', x: 6, z: 0, w: 4, d: 5 },
        { id: 'hall', name: 'Hall', floor: 'tile', x: 0, z: 5, w: 4, d: 2 },
        { id: 'balcony', name: 'Balcony', floor: 'deck', x: 1, z: -1.8, w: 5, d: 1.8, type: 'balcony' },
      ],
      items: [
        { id: 'd-bal', kind: 'door', x: 3.5, z: 0.21, rot: 0 },
        { id: 'd-hall', kind: 'door', x: 1.5, z: 5.21, rot: 0 },
        { id: 'd-front', kind: 'door', x: 2.5, z: 6.79, rot: Math.PI },
        { id: 'w-bed', kind: 'window', x: 8, z: 0.21, rot: 0 },
      ],
    },
  ],
}
await H((plan) => {
  const h = window.__homescape
  h.getState().layout.setLayout(plan)
  h.setTheme('day')
  h.setMode('edit')
  h.select(null)
}, plan)
await p.waitForSelector('body[data-ready="1"]', { state: 'attached', timeout: 60_000 })
await settle(2000)

// --- The edit card: House / Apartment, then the building floor ---
await p.waitForSelector('#home-type')
ok((await apartment()) === null && !(await p.$('#apartment-floor')), 'A plan starts as a house; the card offers House / Apartment and no floor yet')
const past0 = (await state()).past.length
await p.click('#home-apartment')
await settle()
ok((await apartment())?.floor === 3 && (await state()).past.length === past0 + 1, 'Apartment makes the home a flat on the 3rd floor, in one undo step')
await p.click('#apartment-floor-up')
await settle(400)
const label = await p.textContent('#apartment-floor')
const shownName = await H(() => import('/src/model/layoutStore.ts').then((m) => m.levelName(window.__homescape.getState().layout.layout.levels[0])))
ok((await apartment())?.floor === 4 && /Floor 4/.test(label) && shownName === 'Floor 4', `One floor up: 4th floor, and the flat's level is named after it ("${label}", "${shownName}")`)

// --- No roof and no roof controls ---
await H(() => {
  window.__homescape.setMode('view')
  window.__homescape.select(null)
})
await settle(2500)
const roofPref = await H(() => import('/src/scene/camera.ts').then((m) => m.useView.getState().roof))
await p.keyboard.press('t')
await settle(300)
const roof = await H(() => window.__homescape.roof())
const roofAfter = await H(() => import('/src/scene/camera.ts').then((m) => m.useView.getState().roof))
ok(!(await p.$('#roof-toggle')) && !roof.covered && Object.values(roof.alpha).every((a) => a === 0) && roofAfter === roofPref, 'A flat has no roof: no roof button, the T key does nothing, the roof stays off')

// --- The street four floors below, the facade down to it ---
const probe = (x, z) => H(([x, z]) => window.__homescape.pick(x, 5, z, 0, -1, 0), [x, z])
const groundHit = await probe(-4, 2.5)
const facade = await H(() => import('/src/scene/Apartment.tsx').then((m) => ({ ...m.facadeDebug })))
ok(groundHit && Math.abs(groundHit.y - (-4 * FLOOR_H - 0.125)) < 0.05, `Next to the flat the street is 4 floors down (hit at ${groundHit?.y.toFixed(2)} m)`)
ok(facade.sides >= 4 && Math.abs(facade.height - 4 * FLOOR_H) < 1e-6, `The building's facade reaches down to the street (${facade.sides} sides, ${facade.height.toFixed(1)} m)`)
await p.screenshot({ path: 'shots/apartment-flat.png' })

// --- People: nobody waits outside while away; arrivals appear inside the entrance ---
const people = await H(async () => {
  const m = await import('/src/model/people.ts')
  const g = await import('/src/model/geometry.ts')
  const lv = window.__homescape.getState().layout.layout.levels[0]
  const away = (apartment) => m.planPeople({ level: lv, entities: {}, registry: null, alarm: 'armed_away', now: Date.now(), residents: 2, apartment }).spots.length
  const inside = (apartment) => {
    const a = m.arrivalPoint(lv, apartment)
    return a ? (g.roomAt(lv.rooms, a.x, a.z)?.id ?? null) : 'none'
  }
  return { flat: away(true), house: away(false), inFlat: inside(true), inHouse: inside(false) }
})
ok(people.flat === 0 && people.house === 2, `While away nobody waits outside a flat's door (flat ${people.flat}, house ${people.house} people outside)`)
// (in a house the first door to the outside is the balcony door here: they arrive on the balcony, outside the rooms)
ok(people.inFlat === 'hall' && people.inHouse !== 'hall' && people.inHouse !== 'living', `People coming home appear inside a flat's entrance, outside a house's door (${people.inFlat}, ${people.inHouse})`)

// --- Walk mode: the entrance door is shut (stairwell), the balcony door stays a passage ---
const walls = await H(async () => {
  const f = await import('/src/scene/fps.ts')
  const lv = window.__homescape.getState().layout.layout.levels[0]
  const across = (segs, x, z, horizontal) => segs.some((s) => (horizontal ? Math.abs(s.z1 - z) < 0.01 && Math.abs(s.z2 - z) < 0.01 && Math.min(s.x1, s.x2) < x && Math.max(s.x1, s.x2) > x : false))
  const shut = f.buildColliders(lv, [], true).segs
  const open = f.buildColliders(lv, [], false).segs
  const g = await import('/src/model/geometry.ts')
  const sp = f.spawnPoint(lv, null, true)
  return { flatFront: across(shut, 2.5, 7, true), houseFront: across(open, 2.5, 7, true), flatBalcony: across(shut, 3.5, 0, true), start: g.roomAt(lv.rooms, sp.x, sp.z)?.id ?? null }
})
ok(walls.flatFront && !walls.houseFront && !walls.flatBalcony, `Walk mode cannot leave a flat through its entrance door; the balcony door stays open (${JSON.stringify(walls)})`)
ok(walls.start === 'hall', `The walk starts inside a flat's entrance, not at the balcony door (${walls.start})`)

// --- Kept on the plan: undo, a reload, back to a house ---
await p.reload()
await p.waitForSelector('body[data-ready="1"]', { state: 'attached', timeout: 60_000 })
await settle(1500)
ok((await apartment())?.floor === 4, 'The flat and its floor are kept across a reload')
await H(() => {
  window.__homescape.setMode('edit')
  window.__homescape.select(null)
})
await p.waitForSelector('#home-house')
await p.click('#home-house')
await settle()
ok((await apartment()) === null && !(await p.$('#apartment-floor')), 'House turns the flat back into a house')
await p.keyboard.press('ControlOrMeta+z')
await settle()
ok((await apartment())?.floor === 4, 'Undo brings the flat back on its floor')
await H(() => window.__homescape.getState().layout.setApartment({ floor: 0 }))
await settle(400)
ok(await p.$eval('#apartment-floor-down', (e) => e.disabled), 'On the ground floor there is no floor lower')
const ground0 = await probe(-4, 2.5)
ok(ground0 && Math.abs(ground0.y + 0.125) < 0.05, 'A ground floor flat has the street at its own level')

// --- The street below a flat: gardens, roads and what stands on them go down with the street, balconies stay up ---
// A flat with a balcony (a plant and a lamp on it), a garden beside it (a door to it, a tree, a bench), a sidewalk with a
// street lamp and a road in front
const D = 3 * FLOOR_H
const streetPlan = {
  version: 1,
  levels: [
    {
      id: 'lvl-s',
      name: '',
      elevation: 0,
      rooms: [
        { id: 's-living', name: 'Living room', floor: 'wood', x: 0, z: 0, w: 6, d: 5 },
        { id: 's-hall', name: 'Hall', floor: 'tile', x: 0, z: 5, w: 4, d: 2 },
        { id: 's-balcony', name: 'Balcony', floor: 'deck', x: 0, z: -1.8, w: 5, d: 1.8, type: 'balcony' },
        { id: 's-garden', name: 'Garden', floor: 'grass', x: -7, z: -1.8, w: 7, d: 8.8, type: 'garden' },
        { id: 's-walk', name: 'Sidewalk', floor: 'sidewalk', x: -20, z: 8, w: 40, d: 2.5, type: 'garden' },
        { id: 's-road', name: 'Road', floor: 'road', x: -20, z: 10.5, w: 40, d: 7, type: 'garden' },
      ],
      items: [
        { id: 's-d-bal', kind: 'door', x: 2.5, z: 0.21, rot: 0 },
        { id: 's-d-hall', kind: 'door', x: 1.5, z: 5.21, rot: 0 },
        { id: 's-d-front', kind: 'door', x: 2.5, z: 6.79, rot: Math.PI },
        { id: 's-d-garden', kind: 'door', x: 0.21, z: 2.5, rot: Math.PI / 2 },
        { id: 's-tree', kind: 'tree', x: -4, z: 2, rot: 0 },
        { id: 's-bench', kind: 'bench', x: -4, z: 5.5, rot: 0 },
        { id: 's-lamp', kind: 'streetLamp', x: 2, z: 9, rot: 0 },
        { id: 's-plant', kind: 'plant', x: 0.8, z: -0.9, rot: 0 },
        { id: 's-blight', kind: 'gardenLight', x: 4.2, z: -0.9, rot: 0, entityId: 'light.t_balcony' },
      ],
    },
  ],
}
await H((plan) => {
  const h = window.__homescape
  h.setEntity({ entity_id: 'light.t_balcony', state: 'on', attributes: { friendly_name: 'Balcony lamp', brightness: 255 } })
  h.getState().layout.setLayout(plan)
  h.setTheme('night')
  h.setMode('edit')
  h.select(null)
}, streetPlan)
await settle(1500)
const obj = (id) => H((id) => window.__homescape.itemObject(id), id)
const down = (x, z) => H(([x, z]) => window.__homescape.pick(x, 5, z, 0, -1, 0), [x, z])
const near = (a, b, e = 0.06) => a != null && Math.abs(a - b) < e
/** World heights of the grounds and items, the lights of the street lamp and the balcony lamp */
const heights = async () => {
  const ys = {}
  for (const id of ['s-tree', 's-bench', 's-lamp', 's-plant', 's-blight', 's-d-garden']) ys[id] = (await obj(id))?.y ?? null
  const ground = { garden: (await down(-6, 0.5))?.y, walk: (await down(-10, 9))?.y, road: (await down(-10, 14))?.y, balcony: (await down(1.8, -0.4))?.y }
  const lights = await H(() => window.__homescape.roomLights())
  const lamp = lights.find((l) => Math.abs(l.pos[0] - 2) < 0.05 && Math.abs(l.pos[2] - 10.02) < 0.05)
  const blamp = lights.find((l) => Math.abs(l.pos[0] - 4.2) < 0.05 && Math.abs(l.pos[2] + 0.9) < 0.05)
  return { ys, ground, lamp, blamp }
}
const covers = (rects, x, z) => (rects ?? []).some((r) => x > r.x && x < r.x + r.w && z > r.z && z < r.z + r.d)
const house = await heights()
ok(
  Object.values(house.ys).every((y) => near(y, 0)) && Object.values(house.ground).every((y) => near(y, 0, 0.02)),
  `In a house the garden, road and their items are at the house's level (${JSON.stringify(house.ys)})`,
)

// Apartment from the card: the 3rd floor
await p.click('#home-apartment')
await settle(1200)
const flat = await heights()
ok((await apartment())?.floor === 3, 'Apartment puts the flat on the 3rd floor')
ok(
  near(flat.ground.garden, -D, 0.02) && near(flat.ground.walk, -D, 0.03) && near(flat.ground.road, -D, 0.03),
  `The garden, sidewalk and road lie on the street, 3 floors down (${[flat.ground.garden, flat.ground.walk, flat.ground.road].map((y) => y?.toFixed(2)).join(', ')} m)`,
)
ok(
  near(flat.ys['s-tree'], -D) && near(flat.ys['s-bench'], -D) && near(flat.ys['s-lamp'], -D),
  `The tree, the bench and the street lamp stand on the street (${['s-tree', 's-bench', 's-lamp'].map((id) => flat.ys[id]?.toFixed(2)).join(', ')} m)`,
)
ok(
  near(flat.ground.balcony, 0, 0.02) && near(flat.ys['s-plant'], 0) && near(flat.ys['s-blight'], 0) && near(flat.ys['s-d-garden'], 0),
  `The balcony, its plant and lamp and the door to the garden stay with the flat (${[flat.ground.balcony, flat.ys['s-plant'], flat.ys['s-blight'], flat.ys['s-d-garden']].map((y) => y?.toFixed(2)).join(', ')} m)`,
)
ok(
  flat.lamp && near(flat.lamp.pos[1], 3.84 - D, 0.02) && near(flat.lamp.y?.[0], -0.6 - D, 0.02) && covers(flat.lamp.rects, -4, 14) && !covers(flat.lamp.rects, 2.5, -0.5),
  `The street lamp lights the street from down there: its light at ${flat.lamp?.pos[1].toFixed(2)} m, from ${flat.lamp?.y?.[0].toFixed(2)} m up, not on the balcony (in a house at ${house.lamp?.pos[1].toFixed(2)} m)`,
)
ok(
  flat.blamp && near(flat.blamp.pos[1], house.blamp?.pos[1] ?? 0.95, 0.02) && covers(flat.blamp.rects, 2.5, -0.5) && !covers(flat.blamp.rects, -1, -1),
  `The balcony lamp keeps lighting the balcony only, not the garden far below (${flat.blamp?.pos[1].toFixed(2)} m)`,
)

// Railing: the balcony's edge toward the garden gets one in a flat (a horizontal ray from the balcony toward the garden)
const across = () => H(() => window.__homescape.pick(0.5, 0.5, -0.9, -1, 0, 0))
const rail = await across()
ok(rail && rail.distance < 0.7, `The balcony has a railing toward the garden far below (hit at ${rail?.distance.toFixed(2) ?? '-'} m)`)
// Walk mode cannot leave through the garden door either, nor over that balcony edge
const shut = await H(async () => {
  const f = await import('/src/scene/fps.ts')
  const lv = window.__homescape.getState().layout.layout.levels[0]
  const along = (segs, x, z) => segs.some((s) => Math.abs(s.x1 - x) < 0.01 && Math.abs(s.x2 - x) < 0.01 && Math.min(s.z1, s.z2) < z && Math.max(s.z1, s.z2) > z)
  const flat = f.buildColliders(lv, [], true).segs
  const house = f.buildColliders(lv, [], false).segs
  return { door: along(flat, 0, 2.5), doorHouse: along(house, 0, 2.5), rail: along(flat, 0, -0.9) }
})
ok(shut.door && !shut.doorHouse && shut.rail, `Walk mode cannot step out of the flat into the garden below: the door and the balcony edge are shut (${JSON.stringify(shut)})`)

// Labels: the garden's name and the selected tree's tag follow them down; the balcony's stays up
const anchorAt = (sel) =>
  H((sel) => {
    let el = document.querySelector(sel)
    while (el && !el.dataset.tf) el = el.parentElement
    const m = el?.dataset.tf?.match(/translate3d\(([-\d.]+)px, ([-\d.]+)px/)
    return m ? { x: Number(m[1]), y: Number(m[2]) } : null
  }, sel)
const proj = (x, y, z) => H(([x, y, z]) => window.__homescape.project(x, y, z), [x, y, z])
const same = (a, b) => Boolean(a && b) && Math.hypot(a.x - b.x, a.y - b.y) < 3
await H(() => window.__homescape.select({ type: 'item', id: 's-tree' }))
await settle(600)
const treeLy = await H(() => import('/src/model/catalog.ts').then((m) => m.labelYOf('tree')))
const tags = {
  garden: [await anchorAt('[data-room-tag="s-garden"]'), await proj(-3.5, 0.15 - D, 2.6)],
  balcony: [await anchorAt('[data-room-tag="s-balcony"]'), await proj(2.5, 0.15, -0.9)],
  tree: [await anchorAt('[data-selected-tag="s-tree"]'), await proj(-4, treeLy - D, 2)],
}
ok(same(...tags.garden) && same(...tags.balcony), `The garden's name sits on the street, the balcony's at the flat (garden ${JSON.stringify(tags.garden)})`)
ok(same(...tags.tree), `The selected tree's tag is above the tree down on the street (${JSON.stringify(tags.tree)})`)
await p.screenshot({ path: 'shots/apartment-street-edit.png' })

// Edit mode: a street item and a street room are dragged on the street (the item stays under the pointer)
await H(() => {
  window.__homescape.select(null)
  window.__homescape.focusRoom('s-garden')
})
await settle(1800)
const dragFrom = async (a, b) => {
  await p.mouse.move(a.x, a.y)
  await p.mouse.down()
  await p.mouse.move(b.x, b.y, { steps: 12 })
  await p.waitForTimeout(200)
  await p.mouse.up()
  await settle(500)
}
const itemOf = (id) => H((id) => window.__homescape.getState().layout.layout.levels[0].items.find((i) => i.id === id), id)
await dragFrom(await proj(-4, 0.45 - D, 5.5), await proj(-2, 0.45 - D, 5.5))
const bench = await itemOf('s-bench')
ok(
  near(bench.x, -2, 0.15) && near(bench.z, 5.5, 0.15) && near((await obj('s-bench'))?.y, -D),
  `Dragging the bench on the street moves it 2 m along with the pointer (now at ${bench.x.toFixed(2)}, ${bench.z.toFixed(2)})`,
)
const cam = await H(() => window.__homescape.camera())
ok(near(cam.target[1], -D, 0.3), `The room bar and a double click frame a garden down on the street (camera target at ${cam.target[1].toFixed(2)} m)`)
await H(() => window.__homescape.select({ type: 'room', id: 's-garden' }))
await settle(500)
await dragFrom(await proj(-6, -D, 0.5), await proj(-7, -D, 0.5))
const garden = await H(() => window.__homescape.getState().layout.layout.levels[0].rooms.find((r) => r.id === 's-garden'))
ok(near(garden.x, -8, 0.01), `Dragging the selected garden on the street moves it 1 m with the pointer (x ${garden.x})`)
await H(() => window.__homescape.getState().layout.undo())
await settle(400)

// The placing ghost reaches the street: a bench card dropped on the garden lands under the pointer, on the street
await H(() => window.__homescape.select(null))
await tab('Garden and balcony').click()
await settle(300)
let ghost = null
await dragCard('Park bench', await proj(-5.5, -D, 0.5), async () => {
  ghost = await H(() => window.__homescape.placement())
})
const added = await H(() => window.__homescape.getState().layout.layout.levels[0].items.filter((i) => i.kind === 'bench' && i.id !== 's-bench'))
ok(
  ghost?.result?.ok && near(ghost.result.x, -5.5, 0.3) && near(ghost.result.z, 0.5, 0.3) && added.length === 1 && near((await obj(added[0]?.id))?.y, -D),
  `A bench card dropped on the garden lands under the pointer on the street (${ghost?.result ? `${ghost.result.x}, ${ghost.result.z}` : '-'})`,
)
await H(() => window.__homescape.getState().layout.undo())
await settle(400)

// Street life: a car drives on the road down on the street
await H(() => {
  window.__homescape.setMode('view')
  window.__homescape.select(null)
  window.__homescape.setTheme('day')
})
await settle(1500)
// (a car may already be driving: then the forced one waits)
await H(() => window.__homescape.street().then((s) => s.force('car')))
await settle(900)
const car = await H(async () => {
  const s = await window.__homescape.street()
  const c = s.cars[0]
  return c ? { x: c.x, z: c.z, hit: (await window.__homescape.pick(c.x, 5, c.z, 0, -1, 0))?.y ?? null } : null
})
ok(car && car.hit > -D + 0.4 && car.hit < -D + 2.2, `A passing car drives on the road down on the street (its roof at ${car?.hit?.toFixed(2) ?? '-'} m)`)
await H(() => window.__homescape.focusRoom('s-garden'))
await settle(1800)
await p.screenshot({ path: 'shots/apartment-street.png' })

// Back to a house: everything is at the house's level again
await H(() => {
  window.__homescape.setMode('edit')
  window.__homescape.select(null)
  window.__homescape.setTheme('night')
})
await p.waitForSelector('#home-house')
await p.click('#home-house')
await settle(1200)
const back = await heights()
ok(
  (await apartment()) === null && Object.values(back.ys).every((y) => near(y, 0)) && Object.values(back.ground).every((y) => near(y, 0, 0.02)) && near(back.lamp?.pos[1], house.lamp?.pos[1] ?? 0, 0.01),
  `House brings the garden, the road and their items back to the house's level (${JSON.stringify(back.ys)})`,
)
const railHouse = await across()
ok(!railHouse || railHouse.distance > 2, 'In a house the balcony needs no railing toward the garden next to it')

ok(errors.length === 0, `No page errors (${errors.slice(0, 3).join(' / ')})`)
await b.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll apartment checks passed')
process.exit(failures ? 1 : 0)

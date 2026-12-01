import type { ReferencePlan } from './referencePlan'
import type { DoorBox, DoorSymbolReader } from './floorPlanDoors'
import { isOutdoorSpace, spaceOf, VIRTUAL_BOUNDARY_RGB, WALL_OPENING_RGB, type DetectedRoom, type DetectedSpaceType } from './floorPlanDetection'
import { indoorFloor } from './generate'
import type { Item, Rect, Room } from './types'
import { APERTURE_INSET, doorSides, inRoom, WALL_IN, wallRuns } from './geometry'
import { checkItem } from './rules'
import { uid } from './ids'
import { imageToWorld } from './floorPlanCoordinates'
import { exactPartition } from './floorPlanLines'
import { regionRuns } from './floorPlanRegions'
import { doorWidth, HINGED_DOOR, isSlidingDoor, isWallOpening, SLIDING_DOOR, STANDARD_DOOR_WALL_MIN, WALL_OPENING } from './catalog'
import { t } from '@/i18n'
import { UserError } from './userError'

export interface FloorPlanImport {
  rooms: Room[]
  items: Item[]
  skippedOpenings: number
  filteredOpenings?: number
  virtualBoundaries?: number
  unresolvedVirtualBoundary?: boolean
  openingDiagnostics?: OpeningDiagnostic[]
}
export interface OpeningOptions { doors: boolean; windows: boolean; narrowOpenings?: boolean; adaptiveDoorWidths?: boolean; cleanGeometry?: boolean; strictOpenings?: boolean; aboveStreet?: boolean
  /** Reads where a door's hinge is and how it opens from the image; without it, and where nothing is drawn, rules decide */
  symbols?: DoorSymbolReader
}
export type OpeningDiagnosticReason = 'accepted' | 'invalid-shape' | 'strict-filter' | 'no-wall' | 'overlap' | 'blocked'
export interface OpeningDiagnostic {
  kind: 'door' | 'window' | 'wall-opening'
  reason: OpeningDiagnosticReason
  widthM: number
  thicknessM: number
  imageX: number
  imageY: number
}
export interface OpeningCandidateCounts { doors: number; windows: number; wallOpenings: number }

type OpeningMaskKind = 0 | 1 | 2 | 3

/** Keep mask color decoding in one place so raw counts and import agree. */
const openingMaskKind = (data: Uint8ClampedArray, index: number): OpeningMaskKind => {
  const offset = index * 4
  if (data[offset + 3] === 0) return 0
  if (Math.abs(data[offset] - 249) < 4 && Math.abs(data[offset + 1] - 115) < 4) return 1
  if (Math.abs(data[offset] - 59) < 4 && Math.abs(data[offset + 1] - 130) < 4) return 2
  return WALL_OPENING_RGB.every((channel, position) => Math.abs(data[offset + position] - channel) < 4) ? 3 : 0
}

/** Counts colored opening components immediately after detection, before 3D placement validation. */
export function countOpeningCandidates(mask: ImageData): OpeningCandidateCounts {
  const { width, height, data } = mask, seen = new Uint8Array(width * height)
  const counts: OpeningCandidateCounts = { doors: 0, windows: 0, wallOpenings: 0 }
  for (let i = 0; i < seen.length; i++) {
    const kind = openingMaskKind(data, i)
    if (!kind || seen[i]) continue
    const queue = [i]; seen[i] = 1
    for (let j = 0; j < queue.length; j++) {
      const p = queue[j], x = p % width, y = Math.floor(p / width)
      for (const next of [x ? p - 1 : -1, x < width - 1 ? p + 1 : -1, y ? p - width : -1, y < height - 1 ? p + width : -1]) {
        if (next >= 0 && !seen[next] && openingMaskKind(data, next) === kind) { seen[next] = 1; queue.push(next) }
      }
    }
    if (queue.length < 4) continue
    if (kind === 1) counts.doors++
    else if (kind === 2) counts.windows++
    else counts.wallOpenings++
  }
  return counts
}

function doorFitsSwing(door: Item, rooms: Room[], swing: 'in' | 'out') {
  const width = doorWidth(door)
  const fx = Math.sin(door.rot), fz = Math.cos(door.rot)
  const room = swing === 'in' ? doorSides(door, rooms).front : doorSides(door, rooms).back
  if (!room) return false
  const sign = swing === 'in' ? 1 : -1
  for (const along of [-width / 2 + .02, 0, width / 2 - .02]) {
    for (const depth of [.06, width * .45, width - .05]) {
      if (!inRoom(room, door.x - fx * APERTURE_INSET + fx * depth * sign + Math.cos(door.rot) * along,
        door.z - fz * APERTURE_INSET + fz * depth * sign - Math.sin(door.rot) * along)) return false
    }
  }
  return true
}

/**
 * Resolve hinged-door swings as a group. A greedy first-door-wins choice can
 * reject a later door at a tight junction even though flipping an earlier door
 * makes both valid. Existing directions are tried first, then the remaining
 * in/out combinations; the native placement rules validate the whole group.
 */
/** Upper bound on partial assignments tried; beyond it the new door is rejected instead of freezing the page */
const SWING_SEARCH_BUDGET = 4096

export function fitDoorSwingCombination(rooms: Room[], fixedItems: Item[], doors: Item[]): Item[] | null {
  const hinged = doors.filter(door => door.kind === 'door' && !isWallOpening(door) && !isSlidingDoor(door))
  let budget = SWING_SEARCH_BUDGET
  const choices = hinged.map(door => {
    const preferred = door.swing ?? 'in'
    return ([preferred, preferred === 'in' ? 'out' : 'in'] as const).filter(swing => doorFitsSwing(door, rooms, swing))
  })
  if (choices.some(choice => !choice.length)) return null
  const assigned: Item[] = []
  const search = (index: number): Item[] | null => {
    if (index < hinged.length) {
      for (const swing of choices[index]) {
        if (--budget < 0) return null
        assigned.push({ ...hinged[index], swing })
        // Validate each partial assignment. This prunes conflicting branches
        // before exploring every remaining in/out combination.
        const trialItems = [...fixedItems, ...assigned]
        const trialLevel = { id: 'import-preview', name: '', rooms, items: trialItems }
        const valid = assigned.every(door => checkItem(trialLevel, door, door.id).ok)
        const result = valid ? search(index + 1) : null
        if (result) return result
        assigned.pop()
      }
      return null
    }
    return assigned.map(door => ({ ...door }))
  }
  return search(0)
}

/**
 * A window detected farther than this inside its room (m) is furniture along the wall: an outer wall lies at and beyond
 * the boundary. Doors are often found together with their swing, which does reach into the room.
 */
const MAX_INWARD = 0.1

/** Cells per side: enough for 10 cm cells in an image of the largest allowed width */
const MAX_CELLS = 1000

/**
 * Type and floor of a generated room. A patio lies on the ground: a terrace would get a railing. In a flat above the
 * street, rooms of type 'garden' are drawn down on the street (apartment.ts > dropFloors), so there it is a terrace.
 */
function roomLook(space: DetectedSpaceType, name = '', aboveStreet = false): Pick<Room, 'type' | 'floor'> {
  switch (space) {
    case 'indoor': return { floor: indoorFloor(name) }
    case 'garage': return { type: 'garage', floor: 'concrete' }
    case 'balcony': return { type: 'balcony', floor: 'deck' }
    case 'patio': return { type: aboveStreet ? 'terrace' : 'garden', floor: 'paving' }
    case 'garden':
    case 'lawn': return { type: 'garden', floor: 'grass' }
  }
}

// Native rooms are orthogonal. Never silently change the reference rotation.
export function buildFloorPlanImport(plan: ReferencePlan, detected: DetectedRoom[], mask: ImageData, options: OpeningOptions | boolean = false): FloorPlanImport {
  const turns = Math.round(plan.rotation / 90)
  if (Math.abs(plan.rotation - turns * 90) > 0.01) throw new UserError(t('Set reference rotation to a multiple of 90° before generating.'))
  const depth = plan.width / plan.aspect
  const enabled: OpeningOptions=typeof options==='boolean'?{doors:options,windows:options}:options
  if (!(plan.width > 0 && depth > 0 && Number.isFinite(depth))) throw new UserError(t('Invalid reference scale.'))
  const nx = Math.min(MAX_CELLS, Math.max(1, Math.ceil(plan.width / 0.10)))
  const nz = Math.min(MAX_CELLS, Math.max(1, Math.ceil(depth / 0.10)))
  const dx = plan.width / nx, dz = depth / nz
  const cells = new Int32Array(nx * nz)
  // The detector emits exact scanline rectangles in a normalized SVG coordinate space.
  const regions = detected.map(room => regionRuns(room.regionPath))
  for (let i = 0; i < detected.length; i++) {
    for (const [x, y, w, h] of regions[i]) {
      const a = Math.max(0, Math.ceil(x / 1000 * nx - .5)), b = Math.min(nx, Math.ceil((x+w)/1000*nx-.5))
      const c = Math.max(0, Math.ceil(y / 1000 * nz - .5)), d = Math.min(nz, Math.ceil((y+h)/1000*nz-.5))
      for (let z = c; z < d; z++) for (let x = a; x < b; x++) cells[z*nx+x] = i+1
    }
  }
  // Split narrow gaps between different room labels at the wall center. Only
  // bridge gaps supported by the corrected structural mask, not open courtyards.
  const base = cells.slice()
  const structural = (x: number, z: number) => mask.data[(Math.min(mask.height-1, Math.floor((z+.5)/nz*mask.height))*mask.width + Math.min(mask.width-1, Math.floor((x+.5)/nx*mask.width)))*4+3] > 0
  const join = (horizontal: boolean) => {
    const length = horizontal ? nx : nz, count = horizontal ? nz : nx
    const step = horizontal ? dx : dz
    for (let row = 0; row < count; row++) {
      const at = (p: number) => horizontal ? row*nx+p : p*nx+row
      for (let p = 0; p < length;) {
        if (!base[at(p)]) { p++; continue }
        const left = base[at(p++)], start = p
        while (p < length && !base[at(p)]) p++
        if (p === length || p === start || left === base[at(p)] || (p-start)*step > .65) continue
        let evidence = 0
        for (let q = start; q < p; q++) if (structural(horizontal ? q : row, horizontal ? row : q)) evidence++
        if (evidence < (p-start)*.6) continue
        for (let q = start; q < p; q++) if (!cells[at(q)]) cells[at(q)] = q < (start+p)/2 ? left : base[at(p)]
      }
    }
  }
  join(true); join(false)
  // Regularize the partition as a whole, rather than simplifying each room
  // separately. Strong, shared axes absorb small scanline offsets and junction
  // holes; narrow strips no longer become independent wall segments.
  const axes = (horizontal: boolean, stronger=false) => {
    const n = horizontal ? nx : nz, m = horizontal ? nz : nx
    const step = horizontal ? dx : dz, crossStep = horizontal ? dz : dx
    const votes = new Float64Array(n+1)
    for(let p=1;p<n;p++) for(let q=0;q<m;q++) {
      const a=horizontal?cells[q*nx+p-1]:cells[(p-1)*nx+q]
      const b=horizontal?cells[q*nx+p]:cells[p*nx+q]
      if(a!==b) votes[p]+=crossStep*(a&&b?2:1)
    }
    const candidates=Array.from({length:n-1},(_,i)=>i+1).filter(p=>votes[p]>=(stronger?.85:.45)).sort((a,b)=>votes[b]-votes[a])
    const picked=[0,n], tolerance=Math.max(1,Math.floor((stronger?.55:.35)/step))
    for(const p of candidates) if(picked.every(q=>Math.abs(p-q)>tolerance)) picked.push(p)
    return picked.sort((a,b)=>a-b)
  }
  const regularize=(stronger=false)=>{
  const xs=axes(true,stronger), zs=axes(false,stronger), clean=new Int32Array(cells.length)
  for(let j=0;j<zs.length-1;j++) for(let i=0;i<xs.length-1;i++) {
    const x0=xs[i], x1=xs[i+1], z0=zs[j], z1=zs[j+1]
    const counts=new Map<number,number>()
    for(let z=z0;z<z1;z++)for(let x=x0;x<x1;x++){
      const id=cells[z*nx+x];counts.set(id,(counts.get(id)??0)+1)
    }
    const winner=[...counts].sort((a,b)=>b[1]-a[1])[0]?.[0]??0
    if(winner)for(let z=z0;z<z1;z++)for(let x=x0;x<x1;x++)clean[z*nx+x]=winner
  }
  return clean
  }
  const clean=regularize()
  // Never drop a detected room during cleanup; use the original partition if
  // an unusually narrow room could not survive regularization.
  const represented=new Set(clean)
  if(detected.every((_,i)=>represented.has(i+1))) cells.set(clean)
  // Optional cleanup of shallow fixture-shaped recesses and wall stubs.
  // Only change room/exterior cells, never transfer space between rooms.
  if(enabled.cleanGeometry) {
    const original=cells.slice(), proposed=cells.slice()
    const scan=(horizontal:boolean)=>{
      const length=horizontal?nx:nz, count=horizontal?nz:nx
      const step=horizontal?dx:dz, cross=horizontal?dz:dx
      const at=(p:number,q:number)=>horizontal?q*nx+p:p*nx+q
      for(let q=1;q<count-1;q++)for(let p=1;p<length-1;) {
        const id=original[at(p,q)], start=p++
        while(p<length&&original[at(p,q)]===id)p++
        const other=original[at(start-1,q)]
        if(p===length||original[at(p,q)]!==other||id===other||(id&&other)||(p-start)*step>.55)continue
        // Require a continuous backing strip on one side and limit the
        // depth of the feature on the other; do not fill long narrow halls.
        let backing=false
        for(const direction of [-1,1]) {
          let depth=0, row=q
          while(depth*cross<=.45&&row>=0&&row<count&&Array.from({length:p-start},(_,i)=>original[at(start+i,row)]===id).every(Boolean)){depth++;row+=direction}
          if(depth*cross>.45||row<0||row>=count)continue
          if(Array.from({length:p-start},(_,i)=>original[at(start+i,row)]===other).every(Boolean))backing=true
        }
        if(!backing)continue
        for(let x=start;x<p;x++)if(proposed[at(x,q)]===id)proposed[at(x,q)]=other
      }
    }
    scan(true);scan(false)
    // Strong safeguards: all room labels and their connected components
    // survive, and no room's footprint changes by more than 8%.
    const stats=(grid:Int32Array)=>{
      const area=new Int32Array(detected.length+1), groups=new Int32Array(area.length), seen=new Uint8Array(grid.length)
      for(let i=0;i<grid.length;i++){
        const id=grid[i];area[id]++;if(!id||seen[i])continue
        groups[id]++;const queue=[i];seen[i]=1
        for(let j=0;j<queue.length;j++){
          const p=queue[j],x=p%nx,z=Math.floor(p/nx)
          for(const n of [x?p-1:-1,x<nx-1?p+1:-1,z?p-nx:-1,z<nz-1?p+nx:-1])if(n>=0&&!seen[n]&&grid[n]===id){seen[n]=1;queue.push(n)}
        }
      }
      return {area,groups}
    }
    const before=stats(original)
    const complexity=(grid:Int32Array)=>{
      let edges=0
      for(let z=0;z<nz;z++)for(let x=0;x<nx;x++){
        const i=z*nx+x
        if(x&&grid[i]!==grid[i-1])edges++
        if(z&&grid[i]!==grid[i-nx])edges++
      }
      return edges
    }
    let best=complexity(original)
    for(const candidate of [proposed,regularize(true)]){
      const after=stats(candidate), score=complexity(candidate)
      if(score<best&&detected.every((_,i)=>after.area[i+1]>0&&after.groups[i+1]===before.groups[i+1]&&Math.abs(after.area[i+1]-before.area[i+1])<=before.area[i+1]*.08)){
        best=score;cells.set(candidate)
      }
    }
  }
  const angle = turns * Math.PI / 2, cos = Math.round(Math.cos(angle)), sin = Math.round(Math.sin(angle))
  const world = (x: number, z: number) => imageToWorld(plan, { x: x / plan.width, y: z / depth })
  // The grid only decides which rooms touch where: its lines go to the exact places of their walls
  const spaces = detected.map(spaceOf)
  const exact = exactPartition({
    cells, nx, nz,
    xs: Float64Array.from({ length: nx + 1 }, (_, line) => line * dx),
    zs: Float64Array.from({ length: nz + 1 }, (_, line) => line * dz),
  }, {
    regions, open: spaces.map(isOutdoorSpace),
    width: mask.width, height: mask.height, barrier: index => mask.data[index * 4 + 3] > 0,
  })
  const rect = (x: number,z: number,w: number,d: number): Rect => {
    const a=world(exact.xs[x],exact.zs[z]), b=world(exact.xs[x+w],exact.zs[z+d])
    // Whole millimetres: the same edge gets the same number in every room
    const r=(v:number)=>Math.round(v*1000)/1000
    const left=r(Math.min(a.x,b.x)), top=r(Math.min(a.z,b.z))
    return {x:left,z:top,w:r(r(Math.max(a.x,b.x))-left),d:r(r(Math.max(a.z,b.z))-top)}
  }
  // Coalesce identical horizontal intervals across consecutive rows.
  const parts: Rect[][] = detected.map(()=>[])
  let active = new Map<string,{id:number;x:number;z:number;w:number;d:number}>()
  for(let z=0;z<=exact.nz;z++) {
    const next = new Map<string,{id:number;x:number;z:number;w:number;d:number}>()
    if(z<exact.nz) for(let x=0;x<exact.nx;) {
      const id=exact.cells[z*exact.nx+x], start=x++
      while(x<exact.nx && exact.cells[z*exact.nx+x]===id)x++
      if(!id)continue
      const key=`${id}:${start}:${x}`, old=active.get(key)
      next.set(key,old?{...old,d:old.d+1}:{id,x:start,z,w:x-start,d:1})
    }
    for(const [key,p] of active) if(!next.has(key)) parts[p.id-1].push(rect(p.x,p.z,p.w,p.d))
    active=next
  }
  const rooms: Room[] = detected.flatMap((r,i)=>{
    const sorted=parts[i].sort((a,b)=>b.w*b.d-a.w*a.d), [main,...extra]=sorted
    if(!main) return []
    const space = spaces[i]
    return [{...main,id:uid('room'),name:r.name||t('Room {n}', { n: r.id }),...roomLook(space,r.name,enabled.aboveStreet),...(extra.length?{parts:extra}:{})}]
  })
  if(rooms.length!==detected.length) throw new UserError(t('Some detected rooms are too small to convert at this resolution.'))
  // Virtual strokes split the detection flood fill, but native Room.open is
  // neighbor-wide. Only open a pair when EVERY shared run is covered by the
  // teal stroke; never silently remove an unrelated physical partition.
  const virtualPixel=(i:number)=>mask.data[i*4+3]>0&&VIRTUAL_BOUNDARY_RGB.every((channel,c)=>Math.abs(mask.data[i*4+c]-channel)<4)
  let hasVirtual=false
  for(let i=0;i<mask.width*mask.height&&!hasVirtual;i++)hasVirtual=virtualPixel(i)
  let virtualBoundaries=0, unresolvedVirtualBoundary=false
  if(hasVirtual){
    const runs=rooms.flatMap(room=>wallRuns(room,rooms,'walls',true).filter(r=>r.neighbor).map(run=>({room,run})))
    const pairs=new Map<string,typeof runs>()
    for(const entry of runs){const key=[entry.room.id,entry.run.neighbor!].sort().join(':');const group=pairs.get(key)??[];group.push(entry);pairs.set(key,group)}
    const covered=(run:typeof runs[number]['run'])=>{
      const length=run.a1-run.a0, count=Math.max(1,Math.ceil(length/.10))
      let hits=0
      for(let j=0;j<count;j++){
        const u=run.a0+(j+.5)/count*length
        const x=(run.horizontal?u:run.line)-plan.x,z=(run.horizontal?run.line:u)-plan.z
        const px=(cos*x-sin*z+plan.width/2)/plan.width*mask.width,py=(sin*x+cos*z+depth/2)/depth*mask.height
        const radius=Math.ceil(.18/plan.width*mask.width)
        let hit=false
        for(let dy=-radius;dy<=radius&&!hit;dy++)for(let dx=-radius;dx<=radius;dx++){
          const a=Math.floor(px)+dx,b=Math.floor(py)+dy
          if(a>=0&&a<mask.width&&b>=0&&b<mask.height&&virtualPixel(b*mask.width+a)){hit=true;break}
        }
        if(hit)hits++
      }
      return hits/count
    }
    for(const group of pairs.values()){
      const scores=group.map(e=>covered(e.run))
      if(scores.every(s=>s>=.85)){
        const {room,run}=group[0];room.open=[...new Set([...(room.open??[]),run.neighbor!])];virtualBoundaries++
      }else if(scores.some(s=>s>.15))unresolvedVirtualBoundary=true
    }
    if(!virtualBoundaries)unresolvedVirtualBoundary=true
  }
  const forcedOpeningPixel=(i:number)=>mask.data[i*4+3]>0&&WALL_OPENING_RGB.every((channel,c)=>Math.abs(mask.data[i*4+c]-channel)<4)
  let hasForcedOpening=false
  for(let i=0;i<mask.width*mask.height&&!hasForcedOpening;i++)hasForcedOpening=forcedOpeningPixel(i)
  if(!enabled.doors&&!enabled.windows&&!hasForcedOpening)return {rooms,items:[],skippedOpenings:0,virtualBoundaries,unresolvedVirtualBoundary}
  // Keep neighbor boundaries separate so openings cannot straddle a junction.
  const walls=rooms.flatMap(r=>wallRuns(r,rooms,'walls',true))
  const items: Item[]=[]
  const level={id:'import-preview',name:'',rooms,items}
  let skippedOpenings=0, filteredOpenings=0
  const openingDiagnostics: OpeningDiagnostic[]=[]
  // Connected components of the orange and blue overlay. Only attach to a
  // compatible native wall with enough clearance for the actual opening.
  const {width,height,data}=mask, seen=new Uint8Array(width*height)
  const kind=(i:number)=>data[i*4+3]===0?0:Math.abs(data[i*4]-249)<4&&Math.abs(data[i*4+1]-115)<4?1:Math.abs(data[i*4]-59)<4&&Math.abs(data[i*4+1]-130)<4?2:forcedOpeningPixel(i)?3:0
  const placed: {horizontal:boolean;line:number;u:number;width:number}[]=[]
  const components:{k:number;w:number;d:number;x:number;z:number;pixels:number;box:DoorBox}[]=[]
  for(let i=0;i<seen.length;i++) {
    const k=kind(i); if(!k||seen[i])continue
    const queue=[i]; seen[i]=1; let minX=width,maxX=0,minY=height,maxY=0
    for(let j=0;j<queue.length;j++) {
      const p=queue[j],x=p%width,y=Math.floor(p/width)
      minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y)
      for(const n of [x>0?p-1:-1,x+1<width?p+1:-1,y>0?p-width:-1,y+1<height?p+width:-1]) if(n>=0&&!seen[n]&&kind(n)===k){seen[n]=1;queue.push(n)}
    }
    const w=(maxX-minX+1)/width*plan.width,d=(maxY-minY+1)/height*depth
    if(queue.length<4 || (k===1&&!enabled.doors) || (k===2&&!enabled.windows))continue
    components.push({k,w,d,x:(minX+maxX+1)/2/width*plan.width,z:(minY+maxY+1)/2/height*depth,pixels:queue.length,box:{x0:minX,y0:minY,x1:maxX,y1:maxY}})
  }
  // Doors first so glazing cannot consume their required passage clearance.
  components.sort((a,b)=>(a.k===2?1:0)-(b.k===2?1:0)||b.pixels-a.pixels)
  /** Opening kinds this import can create; each one picks the walls it may go on */
  type Variant = { width: number; type: 'hinged' | 'sliding' | 'opening' | 'window'; forced?: boolean }
  const step20 = (n: number) => Math.round(n * 20) / 20
  const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
  const fitsWall = (variant: Variant, run: (typeof walls)[number]) => {
    // A user-drawn (yellow) opening may go on any wall, half walls included
    if (variant.forced) return true
    switch (variant.type) {
      case 'window': return !run.half && !run.interior
      // A door wider than any hinged door is a patio door on the facade, and an open passage inside
      case 'sliding': return !run.half && !run.interior
      case 'opening': return !run.half && run.interior
      case 'hinged': return !run.half
    }
  }

  // An image that changed since the detection no longer fits the mask
  const symbols = enabled.symbols?.width === width && enabled.symbols.height === height ? enabled.symbols : undefined

  for (const { k, w, d, x: mx, z: mz, box } of components) {
    const span = Math.max(w, d), thickness = Math.min(w, d)
    const diagnostic = { kind: (k === 1 ? 'door' : k === 2 ? 'window' : 'wall-opening') as OpeningDiagnostic['kind'], widthM: span, thicknessM: thickness, imageX: mx / plan.width, imageY: mz / depth }
    if (span < .5 || span / thickness < 1.35 || (k === 1 && span > SLIDING_DOOR.max + .2)) {
      openingDiagnostics.push({ ...diagnostic, reason: 'invalid-shape' }); skippedOpenings++; continue
    }
    if (k !== 3 && enabled.strictOpenings && (span / thickness < (k === 2 ? 1.8 : 1.5) || thickness > .65 || (k !== 2 && span < .55) || (k === 2 && span < .6))) {
      openingDiagnostics.push({ ...diagnostic, reason: 'strict-filter' }); filteredOpenings++; continue
    }
    const p = world(mx, mz)
    const horizontal = (w >= d) === (Math.abs(cos) === 1)
    // Standard width remains the first choice for ordinary doors; smaller hinged doors are tried before the optional
    // doorless fallback. Width is the actual wall cutout.
    let variants: Variant[]
    if (k === 3) variants = [{ width: clamp(step20(span), WALL_OPENING.min, WALL_OPENING.max), type: 'opening', forced: true }]
    else if (k === 2) variants = [{ width: clamp(step20(span), .5, 3), type: 'window' }]
    else {
      const wide = span > HINGED_DOOR.max + .1
      variants = [
        ...(wide ? [
          { width: clamp(step20(span), SLIDING_DOOR.min, SLIDING_DOOR.max), type: 'sliding' as const },
          { width: clamp(step20(span), WALL_OPENING.min, WALL_OPENING.max), type: 'opening' as const },
        ] : []),
        { width: 1, type: 'hinged' as const },
        ...(enabled.adaptiveDoorWidths ? [.9, .8, .7, .6].filter(n => n <= Math.max(.6, span + .1)).map(width => ({ width, type: 'hinged' as const })) : []),
        ...(enabled.narrowOpenings && span >= .55 ? [{ width: clamp(Math.floor(span * 20) / 20, .6, .9), type: 'opening' as const }] : []),
      ]
    }
    const symbol = k === 1 ? symbols?.read(box) : null
    /** From the middle of the door to its drawn hinge, and to where it opens, in the plan */
    const toward = (x: number, z: number) => {
      const point = world(mx + x, mz + z)
      return { x: point.x - p.x, z: point.z - p.z }
    }
    const along = symbol?.hinge ? (symbol.hinge === 'low' ? -1 : 1) : 0
    const toHinge = along ? toward(w >= d ? along : 0, w >= d ? 0 : along) : null
    const toOpen = symbol ? toward(w >= d ? 0 : symbol.side, w >= d ? symbol.side : 0) : null
    const loose = k === 3 || !enabled.strictOpenings
    let accepted = false, duplicate = false, foundWall = false
    for (const variant of variants) {
      if (accepted || duplicate) break
      const openingWidth = variant.width
      const half = openingWidth / 2 + WALL_IN + .03
      // A standard door needs the standard wall; narrower hinged doors exist precisely for shorter walls
      const minimumWall = variant.type === 'hinged' ? (openingWidth >= 1 ? Math.max(2 * half, STANDARD_DOOR_WALL_MIN) : 2 * half + .02) : 2 * half
      const candidates = walls.filter(r => r.horizontal === horizontal && fitsWall(variant, r) && r.a1 - r.a0 >= minimumWall).map(r => {
        const along = horizontal ? p.x : p.z, across = horizontal ? p.z : p.x
        const u = Math.max(r.a0 + half, Math.min(r.a1 - half, along))
        const inward = r.side === 'back' || r.side === 'left' ? across - r.line : r.line - across
        return { r, u, dist: Math.hypot(across - r.line, along - u), shift: Math.abs(along - u), inward }
      }).filter(c => (k !== 2 || c.inward <= MAX_INWARD) && c.dist <= (loose ? .35 : .30) && c.shift <= (loose ? .18 : .15)).sort((a, b) => a.dist - b.dist)
      if (candidates.length) foundWall = true
      for (const { r, u } of candidates) {
        if (placed.some(q => q.horizontal === horizontal && Math.abs(q.line - r.line) < .06 && Math.abs(q.u - u) < (q.width + openingWidth) / 2 + .08)) { duplicate = true; continue }
        const rot = r.side === 'back' ? 0 : r.side === 'front' ? Math.PI : r.side === 'left' ? Math.PI / 2 : -Math.PI / 2
        const fx = Math.sin(rot), fz = Math.cos(rot)
        const x = (horizontal ? u : r.line) + fx * APERTURE_INSET, z = (horizontal ? r.line : u) + fz * APERTURE_INSET
        const shape: Partial<Item> =
          variant.type === 'window' ? { len: openingWidth, fixed: true }
          : variant.type === 'opening' ? { variant: 'opening', len: openingWidth }
          : variant.type === 'sliding' ? { variant: 'sliding', len: openingWidth }
          : openingWidth !== 1 ? { len: openingWidth } : {}
        const item: Item = { id: uid('it'), kind: k === 2 ? 'window' : 'door', x, z, rot, ...shape }
        if (variant.type === 'hinged') {
          // Seen from the room of the door, left is toward (-cos, sin). Without a symbol the hinge is at the closer end of the wall.
          item.hinge = toHinge ? (toHinge.z * Math.sin(rot) - toHinge.x * Math.cos(rot) > 0 ? 'left' : 'right')
            : (u - r.a0 < r.a1 - u) === (Math.cos(rot) - Math.sin(rot) > 0) ? 'left' : 'right'
          // Only tried first: where the door does not fit like that, it opens the other way
          if (toOpen) item.swing = toOpen.x * fx + toOpen.z * fz > 0 ? 'in' : 'out'
          // Resolve this door together with the hinged doors near it (in/in, in/out, out/in, out/out at tight
          // junctions). Doors further away cannot share a swing area, so they stay fixed: searching every door of the
          // plan grows exponentially with the number of doors.
          const near = items.filter(e => e.kind === 'door' && !isWallOpening(e) && !isSlidingDoor(e) && Math.hypot(e.x - item.x, e.z - item.z) < 3)
          const fixedItems = items.filter(e => !near.includes(e))
          const fitted = fitDoorSwingCombination(rooms, fixedItems, [...near, item])
          if (!fitted) continue
          for (const resolved of fitted.slice(0, -1)) {
            const existing = items.find(entry => entry.id === resolved.id)
            if (existing) existing.swing = resolved.swing
          }
          item.swing = fitted[fitted.length - 1].swing
        }
        if (!checkItem(level, item).ok) continue
        placed.push({ horizontal, line: r.line, u, width: openingWidth })
        items.push(item)
        openingDiagnostics.push({ ...diagnostic, widthM: openingWidth, reason: 'accepted' })
        accepted = true
        break
      }
    }
    if (!accepted) {
      openingDiagnostics.push({ ...diagnostic, reason: duplicate ? 'overlap' : foundWall ? 'blocked' : 'no-wall' })
      if (!duplicate) skippedOpenings++
    }
  }
  return {rooms,items,skippedOpenings,filteredOpenings,virtualBoundaries,unresolvedVirtualBoundary,openingDiagnostics}
}

export async function readOpeningMask(url: string): Promise<ImageData> {
  const image = new Image()
  image.src=url
  await image.decode()
  const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight
  const ctx=canvas.getContext('2d')
  if(!ctx)throw new Error('Unable to read detection mask.')
  ctx.drawImage(image,0,0)
  return ctx.getImageData(0,0,canvas.width,canvas.height)
}

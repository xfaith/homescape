import type { ReferencePlan } from './referencePlan'
import { VIRTUAL_BOUNDARY_RGB, type DetectedRoom } from './floorPlanDetection'
import type { Item, Rect, Room } from './types'
import { APERTURE_INSET, doorSides, inRoom, WALL_IN, wallRuns } from './geometry'
import { checkItem } from './rules'
import { uid } from './ids'

export interface FloorPlanImport {
  rooms: Room[]
  items: Item[]
  skippedOpenings: number
  filteredOpenings?: number
  virtualBoundaries?: number
  unresolvedVirtualBoundary?: boolean
}
export interface OpeningOptions { doors: boolean; windows: boolean; narrowOpenings?: boolean; adaptiveDoorWidths?: boolean; cleanGeometry?: boolean; strictOpenings?: boolean }

// Native rooms are orthogonal. Never silently change the reference rotation.
export function buildFloorPlanImport(plan: ReferencePlan, detected: DetectedRoom[], mask: ImageData, options: OpeningOptions | boolean = false): FloorPlanImport {
  const turns = Math.round(plan.rotation / 90)
  if (Math.abs(plan.rotation - turns * 90) > 0.01) throw new Error('Set reference rotation to a multiple of 90° before generating.')
  const depth = plan.width / plan.aspect
  const enabled: OpeningOptions=typeof options==='boolean'?{doors:options,windows:options}:options
  if (!(plan.width > 0 && depth > 0)) throw new Error('Invalid reference scale.')
  const nx = Math.min(400, Math.max(1, Math.ceil(plan.width / 0.10)))
  const nz = Math.min(400, Math.max(1, Math.ceil(depth / 0.10)))
  const dx = plan.width / nx, dz = depth / nz
  const cells = new Int32Array(nx * nz)
  // The detector emits exact scanline rectangles in a normalized SVG coordinate space.
  for (let i = 0; i < detected.length; i++) {
    const runs = detected[i].regionPath.matchAll(/M([\d.eE+-]+)\s+([\d.eE+-]+)h([\d.eE+-]+)v([\d.eE+-]+)h[\d.eE+-]+Z/g)
    for (const m of runs) {
      const [x, y, w, h] = m.slice(1).map(Number)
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
  const world = (x: number, z: number) => ({ x: plan.x + cos*(x-plan.width/2)+sin*(z-depth/2), z: plan.z-sin*(x-plan.width/2)+cos*(z-depth/2) })
  const rect = (x: number,z: number,w: number,d: number): Rect => {
    const a=world(x*dx,z*dz), b=world((x+w)*dx,(z+d)*dz)
    const r=(v:number)=>Math.round(v*100000)/100000
    const left=r(Math.min(a.x,b.x)), top=r(Math.min(a.z,b.z))
    return {x:left,z:top,w:r(Math.max(a.x,b.x))-left,d:r(Math.max(a.z,b.z))-top}
  }
  // Coalesce identical horizontal intervals across consecutive rows.
  const parts: Rect[][] = detected.map(()=>[])
  let active = new Map<string,{id:number;x:number;z:number;w:number;d:number}>()
  for(let z=0;z<=nz;z++) {
    const next = new Map<string,{id:number;x:number;z:number;w:number;d:number}>()
    if(z<nz) for(let x=0;x<nx;) {
      const id=cells[z*nx+x], start=x++
      while(x<nx && cells[z*nx+x]===id)x++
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
    return [{...main,id:uid('room'),name:r.name||`Room ${r.id}`,floor:'wood',...(extra.length?{parts:extra}:{})}]
  })
  if(rooms.length!==detected.length) throw new Error('Some detected rooms are too small to convert at this resolution.')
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
  if(!enabled.doors&&!enabled.windows)return {rooms,items:[],skippedOpenings:0,virtualBoundaries,unresolvedVirtualBoundary}
  // Keep neighbor boundaries separate so openings cannot straddle a junction.
  const walls=rooms.flatMap(r=>wallRuns(r,rooms,'walls',true))
  const items: Item[]=[]
  const level={id:'import-preview',name:'',rooms,items}
  let skippedOpenings=0, filteredOpenings=0
  // Connected components of the orange and blue overlay. Only attach to a
  // compatible native wall with enough clearance for the actual opening.
  const {width,height,data}=mask, seen=new Uint8Array(width*height)
  const kind=(i:number)=>data[i*4+3]===0?0:Math.abs(data[i*4]-249)<4&&Math.abs(data[i*4+1]-115)<4?1:Math.abs(data[i*4]-59)<4&&Math.abs(data[i*4+1]-130)<4?2:0
  const placed: {horizontal:boolean;line:number;u:number;width:number}[]=[]
  const components:{k:number;w:number;d:number;x:number;z:number;pixels:number}[]=[]
  for(let i=0;i<seen.length;i++) {
    const k=kind(i); if(!k||seen[i])continue
    const queue=[i]; seen[i]=1; let minX=width,maxX=0,minY=height,maxY=0
    for(let j=0;j<queue.length;j++) {
      const p=queue[j],x=p%width,y=Math.floor(p/width)
      minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y)
      for(const n of [x>0?p-1:-1,x+1<width?p+1:-1,y>0?p-width:-1,y+1<height?p+width:-1]) if(n>=0&&!seen[n]&&kind(n)===k){seen[n]=1;queue.push(n)}
    }
    const w=(maxX-minX+1)/width*plan.width,d=(maxY-minY+1)/height*depth,span=Math.max(w,d)
    if(span<.35 || queue.length<4 || (k===1?!enabled.doors:!enabled.windows))continue
    components.push({k,w,d,x:(minX+maxX+1)/2/width*plan.width,z:(minY+maxY+1)/2/height*depth,pixels:queue.length})
  }
  // Doors first so glazing cannot consume their required passage clearance.
  components.sort((a,b)=>a.k-b.k||b.pixels-a.pixels)
  for(const {k,w,d,x:mx,z:mz} of components) {
    const span=Math.max(w,d), thickness=Math.min(w,d)
    if(span<.5 || span/thickness<1.35 || (k===1&&span>1.8)){skippedOpenings++;continue}
    if(enabled.strictOpenings&&(span/thickness<(k===1?1.5:1.8)||thickness>.65||(k===1&&span<.55)||(k===2&&span<.6))){filteredOpenings++;continue}
    const p=world(mx,mz)
    const horizontal=(w>=d)===(Math.abs(cos)===1)
    // Standard width remains the first choice; smaller hinged doors are tried
    // before the optional doorless fallback. Width is the actual wall cutout.
    const narrowWidth=Math.max(.6,Math.min(.9,Math.floor(span*20)/20))
    const widths=k===1?[{width:1,opening:false},...(enabled.adaptiveDoorWidths?[.9,.8,.7,.6].filter(n=>n<=Math.max(.6,span+.1)).map(width=>({width,opening:false})):[]),...(enabled.narrowOpenings&&span>=.55?[{width:narrowWidth,opening:true}]:[])]:[{width:Math.min(3,Math.max(.5,Math.round(span*20)/20)),opening:false}]
    let accepted=false, duplicate=false
    for(const {width:openingWidth,opening:narrow} of widths) {
    if(accepted||duplicate)break
    const half=openingWidth/2+WALL_IN+.03
    const candidates=walls.filter(r=>r.horizontal===horizontal&&!r.half&&(k===1||!r.interior)&&(!narrow||r.interior)&&r.a1-r.a0>=2*half).map(r=>{
      const along=horizontal?p.x:p.z, across=horizontal?p.z:p.x
      const u=Math.max(r.a0+half,Math.min(r.a1-half,along))
      return {r,u,dist:Math.hypot(across-r.line,along-u),shift:Math.abs(along-u)}
    }).filter(c=>c.dist<=(enabled.strictOpenings?.30:.35)&&c.shift<=(enabled.strictOpenings?.15:.18)).sort((a,b)=>a.dist-b.dist)
    for(const {r,u} of candidates) {
      if(placed.some(p=>p.horizontal===horizontal&&Math.abs(p.line-r.line)<.06&&Math.abs(p.u-u)<(p.width+openingWidth)/2+.08)){duplicate=true;continue}
      const rot=r.side==='back'?0:r.side==='front'?Math.PI:r.side==='left'?Math.PI/2:-Math.PI/2
      const fx=Math.sin(rot),fz=Math.cos(rot),x=(horizontal?u:r.line)+fx*APERTURE_INSET,z=(horizontal?r.line:u)+fz*APERTURE_INSET
      const item:Item={id:uid('it'),kind:k===1?'door':'window',x,z,rot,...(k===2?{len:openingWidth,fixed:true}:narrow?{variant:'opening',len:openingWidth}:openingWidth!==1?{len:openingWidth}:{} )}
      // Infer a safe swing, not the original arc: verify the entire leaf
      // envelope is inside an actual room, then run native placement checks.
      if(k===1&&!narrow) {
        const sides=doorSides(item,rooms)
        const fits=(swing:'in'|'out')=>{
          const room=swing==='in'?sides.front:sides.back
          if(!room)return false
          const sign=swing==='in'?1:-1
          for(const along of [-openingWidth/2+.02,0,openingWidth/2-.02])for(const depth of [.06,openingWidth*.45,openingWidth-.05]){
            if(!inRoom(room,x-fx*APERTURE_INSET+fx*depth*sign+Math.cos(rot)*along,z-fz*APERTURE_INSET+fz*depth*sign-Math.sin(rot)*along))return false
          }
          return true
        }
        const swing=(['in','out'] as const).find(swing=>fits(swing)&&checkItem(level,{...item,swing}).ok)
        if(!swing)continue
        item.swing=swing
        item.hinge=(u-r.a0<r.a1-u)===(Math.cos(rot)-Math.sin(rot)>0)?'left':'right'
      }
      if(!checkItem(level,item).ok)continue
      placed.push({horizontal,line:r.line,u,width:openingWidth});items.push(item);accepted=true;break
    }
    }
    if(!accepted&&!duplicate)skippedOpenings++
  }
  return {rooms,items,skippedOpenings,filteredOpenings,virtualBoundaries,unresolvedVirtualBoundary}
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

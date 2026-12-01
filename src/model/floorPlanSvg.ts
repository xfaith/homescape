import { t } from '@/i18n'
import { MAX_PAGE_ASPECT, pageFile, pageScale } from './pageImage'
import { imageHeaderSize, isTooLarge, MAX_MEGAPIXELS } from './referencePlan'
import { UserError } from './userError'

/*
 * SVG files as images. An SVG is a document and can come from anyone: it can hold scripts, links to other servers and
 * references that multiply until the browser hangs.
 *
 * - The file itself is never shown. It is read into a document that runs and loads nothing, and only known drawing
 *   elements are copied from there. Scripts, web pages inside it (foreignObject), filters and animations are left out.
 * - References stay inside the file. Pictures have to be embedded, and their size is checked like that of any image.
 * - The copy is only ever drawn as an image (`<img>`), where browsers run no scripts and load nothing either. Never put it
 *   into the page.
 *
 * It becomes an ordinary PNG, so nothing after this knows about SVG.
 */

const MAX_FILE_MB = 10
/** Elements that are drawn, counting every repetition */
const MAX_DRAWN = 500_000
const MAX_DEPTH = 200
/** Longest chain of elements and references, so counting them cannot run out of stack */
const MAX_CHAIN = 2000
/** Old Illustrator files use entities as short names for web addresses, so short ones are fine */
const MAX_ENTITY_USES = 10_000
/** Sizes in a file can be anything from tiny units to millimetres of a whole street */
const MIN_SIZE = 1e-3
const MAX_SIZE = 1e7

const SVG = 'http://www.w3.org/2000/svg'
const XML = 'http://www.w3.org/XML/1998/namespace'
const ELEMENTS = new Set([
  'svg', 'g', 'a', 'defs', 'symbol', 'use', 'switch', 'style', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'textPath', 'image', 'clipPath', 'mask', 'pattern', 'marker', 'linearGradient', 'radialGradient', 'stop',
])
/** Pixels per unit */
const UNITS: Record<string, number> = { '': 1, px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, pc: 16 }

const damaged = () => new UserError(t('This SVG file could not be opened. It may be damaged.'))
const tooComplex = () => new UserError(t('This SVG file is too complex to open safely. Save it as PNG or PDF and use that instead.'))
const noSize = () => new UserError(t('This SVG file has no usable size. Save it as PNG or PDF and use that instead.'))

/** Known by its content, like every other file: some systems give files no type */
export async function isSvg(file: Blob): Promise<boolean> {
  const start = new TextDecoder().decode(await file.slice(0, 65_536).arrayBuffer()).trimStart()
  return start.startsWith('<') && /<(?:[\w-]+:)?svg[\s>/]/.test(start)
}

/** Entities can grow a small file to gigabytes when they contain each other, or are long and used often */
function checkEntities(text: string) {
  const all = text.match(/<!ENTITY/gi)?.length ?? 0
  if (!all) return
  const simple = [...text.matchAll(/<!ENTITY\s+[\w:.-]{1,100}\s+(?:"([^"]{0,200})"|'([^']{0,200})')\s*>/g)].map(match => match[1] ?? match[2])
  const uses = text.match(/&[^#;\s][^;\s]{0,60};/g)?.length ?? 0
  if (simple.length !== all || uses > MAX_ENTITY_USES || simple.some(value => /[&%<]/.test(value))) throw tooComplex()
}

/**
 * Styles without anything that loads, or that takes long to draw. Escapes and comments could hide such a part, so they go
 * first. Every pattern also matches when its end is missing, and looks at no part twice: otherwise a long text could take
 * forever.
 */
function cleanStyle(css: string): string {
  return css
    .replace(/\\/g, '')
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '')
    .replace(/@(?:import|namespace|charset)[^;]*;?/gi, '')
    .replace(/@font-face[^}]*\}?/gi, '')
    .replace(/url\([^)]*\)?/gi, url => (/^url\(\s*["']?#/i.test(url) ? url : 'none'))
    .replace(/(?:image-set|image|src)\(/gi, 'none(')
    .replace(/data:/gi, 'none:')
    .replace(/filter\s*:/gi, 'none:')
}

/** The bytes of an embedded picture; null when it is a link or something else */
function embedded(href: string): Uint8Array<ArrayBuffer> | null {
  const match = /^\s*data:image\/(?:png|jpe?g|webp);base64,/i.exec(href)
  if (!match) return null
  try {
    return Uint8Array.from(atob(href.slice(match[0].length)), character => character.charCodeAt(0))
  } catch {
    return null
  }
}

/** A copy with known drawing elements only */
function safeCopy(source: Element): SVGSVGElement {
  const target = document.implementation.createDocument(SVG, 'svg', null)
  let pixels = 0
  const copyAttributes = (from: Element, to: Element) => {
    for (const { namespaceURI, localName, name, value } of from.attributes) {
      if (localName === 'href') {
        if (from.localName === 'image') {
          const bytes = embedded(value), size = bytes && imageHeaderSize(bytes)
          if (!size) continue
          pixels += size.width * size.height
          if (isTooLarge(size) || pixels > MAX_MEGAPIXELS * 1_000_000) throw tooComplex()
          to.setAttribute('href', value.trim())
        } else if (value.trim().startsWith('#')) to.setAttribute('href', value.trim())
      } else if (name === 'xml:space') to.setAttributeNS(XML, name, value)
      else if (!namespaceURI && !/^(?:on|xmlns|filter$|src)/i.test(localName)) {
        to.setAttribute(localName, localName === 'style' || /[(\\]/.test(value) ? cleanStyle(value) : value)
      }
    }
  }
  const copyChildren = (from: Element, to: Element, depth: number) => {
    if (depth > MAX_DEPTH) throw tooComplex()
    for (const node of from.childNodes) {
      if (node instanceof Element) {
        if (node.namespaceURI !== SVG || !ELEMENTS.has(node.localName)) continue
        const copy = target.createElementNS(SVG, node.localName)
        copyAttributes(node, copy)
        if (node.localName === 'style') copy.textContent = cleanStyle(node.textContent ?? '')
        else copyChildren(node, copy, depth + 1)
        to.append(copy)
      } else if (node instanceof Text) to.append(target.createTextNode(node.data))
    }
  }
  const root = target.documentElement as unknown as SVGSVGElement
  copyAttributes(source, root)
  copyChildren(source, root, 0)
  return root
}

/**
 * How many elements are drawn: an element that is used twice counts twice, so ten levels of ten uses are found although the
 * file is small. References in style sheets are not followed. Infinity when something contains itself.
 */
function countDrawn(root: Element): number {
  const ids = new Map<string, Element>()
  for (const element of root.querySelectorAll('[id]')) if (!ids.has(element.id)) ids.set(element.id, element)
  const counts = new Map<Element, number>(), open = new Set<Element>()
  const count = (element: Element): number => {
    const known = counts.get(element)
    if (known !== undefined) return known
    if (open.has(element) || open.size > MAX_CHAIN) return Infinity
    open.add(element)
    let sum = 1
    for (const child of element.children) sum += count(child)
    for (const { name, value } of element.attributes) {
      const references = name === 'href' ? (element.localName !== 'a' && value.startsWith('#') ? [value.slice(1)] : []) : [...value.matchAll(/url\(\s*["']?#([^"')\s]+)/gi)].map(match => match[1])
      for (const id of references) {
        const used = ids.get(id)
        if (used) sum += count(used)
      }
    }
    open.delete(element)
    counts.set(element, sum)
    return sum
  }
  return count(root)
}

function lengthOf(value: string | null): number | null {
  if (!value || value.length > 40) return null
  const match = /^\s*\+?(\d*\.?\d+(?:e[+-]?\d+)?)\s*([a-z]*)\s*$/i.exec(value)
  const unit = match && UNITS[match[2].toLowerCase()]
  return match && unit ? Number(match[1]) * unit : null
}

/** Size of the drawing, and the part of its coordinates that is shown */
function sizeOf(root: Element): { width: number; height: number; viewBox: string } {
  const box = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  const view = box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0 ? box : null
  const given = { width: lengthOf(root.getAttribute('width')), height: lengthOf(root.getAttribute('height')) }
  const aspect = view && view[2] / view[3]
  const width = given.width ?? (aspect && given.height ? given.height * aspect : view?.[2])
  const height = given.height ?? (aspect && given.width ? given.width / aspect : view?.[3])
  if (!width || !height) throw noSize()
  const short = Math.min(width, height), long = Math.max(width, height)
  if (!(short >= MIN_SIZE && long <= MAX_SIZE && long / short <= MAX_PAGE_ASPECT)) throw noSize()
  return { width, height, viewBox: view ? view.join(' ') : `0 0 ${width} ${height}` }
}

/** The safe copy of an SVG file, as text, and the size to draw it at */
export function prepareSvg(text: string): { svg: string; width: number; height: number } {
  checkEntities(text)
  const parsed = new DOMParser().parseFromString(text, 'image/svg+xml')
  const source = parsed.documentElement
  if (parsed.getElementsByTagName('parsererror').length || source.namespaceURI !== SVG || source.localName !== 'svg') throw damaged()
  const root = safeCopy(source)
  if (countDrawn(root) > MAX_DRAWN) throw tooComplex()
  const size = sizeOf(root), scale = pageScale(size.width, size.height)
  const width = Math.max(1, Math.floor(size.width * scale)), height = Math.max(1, Math.floor(size.height * scale))
  root.setAttribute('viewBox', size.viewBox)
  root.setAttribute('width', String(width))
  root.setAttribute('height', String(height))
  return { svg: new XMLSerializer().serializeToString(root), width, height }
}

/** An SVG file as a PNG file, on white like paper: most drawings have dark lines and no background */
export async function svgImage(file: File): Promise<File> {
  if (file.size > MAX_FILE_MB * 1024 * 1024) throw new UserError(t('The file is too large. Use an image under {size} MB.', { size: MAX_FILE_MB }))
  const { svg, width, height } = prepareSvg(await file.text())
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw damaged()
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    context.drawImage(image, 0, 0, width, height)
    return await pageFile(canvas, file.name.replace(/\.svg$/i, ''), t('This SVG file is empty, or its content cannot be shown. Save it as PNG or PDF and use that instead.'))
  } catch (error) {
    if (error instanceof UserError) throw error
    console.warn(error)
    throw damaged()
  } finally {
    URL.revokeObjectURL(url)
  }
}

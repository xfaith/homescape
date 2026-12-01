/* Small images for the floor plan checks (floor-plan-check.mjs). */

/**
 * AVIF and HEIC, 128 x 64: red and green above, blue and light gray below. Made for the checks with Pillow and
 * pillow-heif, since browsers cannot write these formats.
 */
export const avifImage = () => Buffer.from(
  'AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAASgAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAgAAAAEAAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAUm1kYXQSAAoJGBl//tEBDQaEMjsTw8PDEMJJJJMoAAAAwhApoioiGqofsLNhsNe20rOo/3xvq9yxA77fbncSY6axmzTzLpHZRVRppn4JYA==',
  'base64')
export const heicImage = () => Buffer.from(
  'AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAVZtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAAAERAAAEAAQAAAAABegABAAAAAAAAAJEAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAA5waXRtAAAAAAABAAAA1mlwcnAAAAC3aXBjbwAAAHhodmNDAQNwAAAAkAAAAAAAHvAA/P34+AAADwNgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAHroCQGEAAQArQgEBA3AAAAMAkAAAAwAAAwAeoBAgQWW6kkprm4CGgwIAAAMAMgAAAwACEGIAAQAHRAHBcrAiQAAAABNjb2xybmNseAABAA0ABoAAAAAUaXNwZQAAAAAAAACAAAAAQAAAABBwaXhpAAAAAAMICAgAAAAXaXBtYQAAAAAAAAABAAEEgQIDBAAAAJltZGF0AAAAjSgBrwng4Vc5dV///II///xiNyH8CiB1BNv/9g0sd/jcg//7rABMnyH3dOvulCVQoFTSZjSKyEIhgj6176cKmSs7+tiR2+2LUIN8OZd/pcrexDr92hOpehXtiN/7PdCd9AY9Rcjv1uFnEOrettH//jYR3+mwd/9XYbu+MXf/4x5Tp88AwvqNqn7//jHv8A==',
  'base64')

/** The same file claiming another size */
export function claiming(image, width, height) {
  const copy = Buffer.from(image), at = copy.indexOf('ispe') + 8
  copy.writeUInt32BE(width, at)
  copy.writeUInt32BE(height, at + 4)
  return copy
}

/** Any box, as AVIF and HEIC files are made of */
export function heifBox(type, content = Buffer.alloc(0)) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(8 + content.length)
  head.write(type, 4, 'latin1')
  return Buffer.concat([head, content])
}

/** Two rooms with a door, 8 x 5 m at 100 units per metre */
export const svgWalls = '<path fill="none" stroke="#222" stroke-width="16" d="M60 60H740V440H60ZM400 60V200M400 290V440"/>'
export const svgFile = (content, attributes = 'viewBox="0 0 800 500"') => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${attributes}>${content}</svg>`

/** Everything in an SVG that could run or load something: it tries to set `hacked` and to reach example.com */
export const hostileSvg = () => `<?xml version="1.0"?>
<?xml-stylesheet href="https://example.com/a.css"?>
${svgFile(`
<script>globalThis.hacked = true</script>
<script href="https://example.com/b.js"/>
<style>@import url("https://example.com/c.css"); @import 'https://example.com/d.css'; @font-face { font-family: x; src: url(https://example.com/e.woff) }
  .a { fill: url(https://example.com/f.svg#g); fi/**/lter: blur(9px) } .b { mask: u\\72l("https://example.com/h.svg#m"); background: image-set("data:image/png;base64,AAAA" 1x), image-set("https://example.com/s.png" 1x) }</style>
<defs><filter id="slow"><feImage href="https://example.com/i.png"/></filter></defs>
${svgWalls}
<g onclick="globalThis.hacked = true" onload="globalThis.hacked = true" filter="url(#slow)"><rect class="a" x="20" y="20" width="4" height="4"/></g>
<animate attributeName="href" values="javascript:globalThis.hacked=true" onbegin="globalThis.hacked = true"/>
<a href="javascript:globalThis.hacked=true" xlink:href="https://example.com/j"><circle r="2" cx="30" cy="30" style="fill: url('https://example.com/k.svg#l')"/></a>
<image href="https://example.com/m.png" width="9" height="9"/>
<image xlink:href="data:image/svg+xml;base64,PHN2Zy8+" width="9" height="9"/>
<use xlink:href="https://example.com/n.svg#o"/>
<foreignObject width="50" height="50"><iframe xmlns="http://www.w3.org/1999/xhtml" src="https://example.com/p" srcdoc="&lt;script&gt;parent.hacked = true&lt;/script&gt;"/><img xmlns="http://www.w3.org/1999/xhtml" src="https://example.com/q.png" onerror="globalThis.hacked = true"/></foreignObject>
`, 'viewBox="0 0 800 500" onload="globalThis.hacked = true" style="background: url(https://example.com/r.png)"')}`

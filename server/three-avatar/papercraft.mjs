import * as T from 'three'
import { readFileSync } from 'node:fs'

// Papercraft spec: 36 units tall, 0.65–0.9 unit matte stock, warm ink edges.
// A vermilion folded skirt, layered ivory cuffs and gold cloud motifs recall the source outfit.
// Overlapping front and back panels and V-folds read at map scale; no gloss or full white outline.
const vertices = [], indices = [], joints = []
const ink = '#57372e', cream = '#fff0d1', gold = '#e9b55d', red = '#bd382d'
const hair = '#34242a', warmHair = '#553535', skin = '#ffd2b3'
const v = new T.Vector3(), n = new T.Vector3()
const [printPath] = process.argv.slice(2)
const print = printPath ? JSON.parse(readFileSync(printPath, 'utf8')) : null
function paperInk(x, y, paper, kind) {
  const u = 77 + x * (kind === 'face' ? 3.8 : 4.0)
  const v = kind === 'face' ? 93 - (y - 26.15) * 5.15 : 121 + (21 - y) * 4
  const x0 = Math.floor(u), y0 = Math.floor(v)
  const r = new T.Color(0, 0, 0)
  let coverage = 0
  for (let dy = 0; dy <= 1; dy++) {
    for (let dx = 0; dx <= 1; dx++) {
      const px = x0 + dx, py = y0 + dy
      if (px < 0 || py < 0 || px >= print.width || py >= print.height) continue
      const i = (py * print.width + px) * 4
      const weight = (1 - Math.abs(u - px)) * (1 - Math.abs(v - py)) * print.rgba[i + 3] / 255
      coverage += weight
      r.r += weight * print.rgba[i] / 255
      r.g += weight * print.rgba[i + 1] / 255
      r.b += weight * print.rgba[i + 2] / 255
    }
  }
  if (coverage < .05) return paper
  return paper.clone().lerp(r.multiplyScalar(1 / coverage), coverage * (kind === 'face' ? .96 : .85))
}
function chibiHeight(y) {
  if (y < 8) return y * .65
  if (y < 21) return 5.2 + (y - 8) * .91
  return 17.03 + (y - 21) * 1.24
}
function panel(points, color, z, thickness = .65, fold = 0, joint = 0, reverse = null, portraitInk = false) {
  const shape = new T.Shape(points.map(([x, y]) => new T.Vector2(x, y)))
  const shapeGeo = new T.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false })
  const p = shapeGeo.getAttribute('position')
  const surface = new T.Color(color), backing = new T.Color(reverse || color), edge = new T.Color(ink)
  function emit(a, b, c) {
    // Tessellate the face cards before bending them so the eyes and mouth sit on the cheek curve.
    const printed = print && portraitInk && a.z > thickness / 2 && b.z > thickness / 2 && c.z > thickness / 2
    const spacing = printed ? (portraitInk === 'face' ? .82 : 1.25) : 2.8
    if ((fold === -.23 || printed) && Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) > spacing) {
      const ab = a.clone().lerp(b, .5), bc = b.clone().lerp(c, .5), ca = c.clone().lerp(a, .5)
      emit(a, ab, ca)
      emit(ab, b, bc)
      emit(ca, bc, c)
      emit(ab, bc, ca)
      return
    }
    const edgeIndex = vertices.length / 9
    const tri = [a, b, c].map(source => {
      v.copy(source)
      const head = T.MathUtils.smoothstep(v.y, 19, 23)
      const width = T.MathUtils.lerp(1.04, 1.2, head)
      const turn = fold === -.23 ? -.022 * v.x * v.x : 0
      const depth = v.z + z + Math.abs(v.x) * fold + turn
      return new T.Vector3(v.x * width + 18, chibiHeight(v.y), depth * (1 + head * .13) + 18)
    })
    n.crossVectors(tri[1].clone().sub(tri[0]), tri[2].clone().sub(tri[0])).normalize()
    const rgb = (n.z > .4 ? surface : n.z < -.4 ? backing : edge).clone().convertLinearToSRGB()
    for (const [index, point] of tri.entries()) {
      const source = [a, b, c][index]
      const paint = printed ? paperInk(source.x, source.y, rgb, portraitInk) : rgb
      vertices.push(...[point.x, point.y, point.z, n.x, n.y, n.z, paint.r, paint.g, paint.b]
        .map(value => Number(value.toFixed(3))))
      joints.push(joint)
    }
    indices.push(edgeIndex, edgeIndex + 1, edgeIndex + 2)
  }
  for (let i = 0; i < p.count; i += 3) {
    emit(...[i, i + 1, i + 2].map(index => new T.Vector3().fromBufferAttribute(p, index)))
  }
  shapeGeo.dispose()
}
const oval = (x,y,rx,ry) => Array.from({length:12}, (_,i) => {
  const t=i*Math.PI/6
  return [x+Math.cos(t)*rx,y+Math.sin(t)*ry]
})
const mirror = (points, sign) => points.map(([x,y]) => [x*sign,y])
const ribbon = [[5,29],[11,28],[14.2,25],[15.3,20],[13,16],[10.7,18],[11.7,21],[10.1,24],[5.5,26]]
panel(ribbon, warmHair, -3.2, .88, -.15, 5)
panel([[7,27.7],[11.7,26.6],[14.3,23.7],[14.6,20.2],[13.4,18],[13.6,21.6],[11.9,24],[8,25.7]], '#e05b42', -2.45, .4, -.15, 5)
panel([[6.5,29.4],[9,29],[12.3,26.1],[14,23.1],[16.1,22.4],[15.2,20.9],[13.4,21.7],[11.5,24.9],[8.65,27.3],[6.4,28.45]], '#ba3934', -.95, .25, -.085, 5)
panel([[4,30],[9,29.5],[13,26],[14.2,21],[13,18],[11,21],[11.4,23.7],[9,26],[4.5,27]], hair, -4.6, .65, .06, 5)
panel([[-8.2,28],[-7.5,31.8],[-5.3,33.8],[-1.5,34.5],[3,34.2],[6.1,32.8],[7.7,30.5],[8.1,27],[6.2,23.4],[-6.3,23.4]], hair, -3.4, 2.5, -.2)
panel([[-5.6,31.2],[-6.8,29.1],[-7,27.2],[-6.2,24.9],[-4.7,23.1],[-2.5,21.95],[0,21.65],[2.5,21.95],[4.7,23.1],[6.2,24.9],[7,27.2],[6.8,29.1],[5.6,31.2]], skin, .9, .75, -.23, 0, warmHair, 'face')
panel([[-7.3,29.2],[-5.6,33],[0,34],[5.6,33],[7.4,29.5],[6.75,26.45],[5.3,28.55],[4.25,29.1],[3.83,28.25],[2.69,29.37],[1.6,28.45],[.72,29.45],[-.48,28.55],[-1.59,29.61],[-3.1,28.65],[-3.91,29.46],[-5.04,28.27],[-6.48,26.7]], hair, 1.65, .7, -.23)
panel([[-5.2,32.12],[-2.4,33.26],[-.18,33.21],[-2.35,32.62],[-4.6,30.93]], '#664248', 2.34, .15, -.23)
panel([[.97,33.19],[3.13,32.84],[5.38,31.74],[5.58,30.82],[3.08,32.17]], '#705051', 2.33, .14, -.23)
panel([[-4.8,32.5],[-1.5,33.3],[2.2,33.5],[4.7,32.6],[1.9,32.7],[-1.8,32.5]], '#80544a', 2.33, .18, -.23)
panel([[-.6,34],[.8,35.9],[2.8,35.5],[3.6,34.3],[2.2,33.5],[.9,34]], gold, -.2, .68, -.18)
panel(oval(1.9,34.8,.53,.5), '#478b95', .56, .16)
panel([[4.4,32.3],[5.18,33.1],[5.68,32.65],[5.9,31.45],[6.96,31.45],[6.48,31.02],[5.45,31.12],[5.32,32.13],[4.94,32.1],[4.07,31.54]], gold, 2.35, .21, -.23)
for (const s of [-1,1]) {
  if (!print) {
  panel(oval(s*2.65,26.14,1.62,1.23), '#fff6e9', 1.91, .15, -.23)
  panel(oval(s*2.51,26.1,1.15,1.17), '#8c5238', 2.15, .14, -.23)
  panel(oval(s*2.53,26.24,.79,.88), '#4b3030', 2.32, .13, -.23)
  panel(oval(s*2.51-.29,26.66,.35,.34), '#fffaf2', 2.55, .12, -.23)
  panel(oval(s*2.51+.31,25.82,.16,.14), '#ffc999', 2.53, .08, -.23)
  panel(mirror([[1.08,26.85],[1.55,27.37],[2.46,27.57],[3.36,27.44],[4.15,26.99],[4.56,27.19],[4.19,26.7],[3.36,27.14],[2.47,27.28],[1.61,27.08]],s), '#593334', 2.49, .14, -.23)
  panel(oval(s*4.08,24.37,.92,.37), '#eaa08e', 1.84, .1, -.23)
  }
  panel(mirror([[6.41,24.95],[6.68,24.61],[6.65,24.16],[6.36,23.95],[6.15,24.37]],s), gold, .89, .25, -.12)
  panel(mirror([[6.42,24.36],[6.8,24.03],[7.01,23.41],[6.95,22.68],[6.61,22.40],[6.27,22.71],[6.14,23.23],[6.24,23.83]],s), '#887ac3', .95, .37, -.12)
  panel(mirror([[6.4,23.85],[6.61,23.67],[6.69,23.11],[6.48,22.92],[6.35,23.21]],s), '#c8bdf5', 1.34, .14, -.12)
}
panel([[-6.45,25.75],[-6.14,24.39],[-6.42,23.03],[-7.46,21.53],[-8.25,21.33],[-8.48,21.80],[-7.65,22.16],[-6.97,23.26],[-6.72,24.44],[-6.86,25.67]], warmHair, .55, .46, -.1)
if (!print) {
  panel([[-.72,23.67],[-.41,23.43],[0,23.36],[.41,23.43],[.72,23.67],[.54,23.16],[0,22.98],[-.54,23.16]], '#994d43', 2, .13, -.23)
  panel(oval(0,23.22,.25,.095), '#ec9988', 2.15, .09, -.23)
}
for (const s of [-1,1]) {
  const leg = s < 0 ? 1 : 2, arm = s < 0 ? 3 : 4
  panel(mirror([[1,8],[4,8],[4,3.4],[3.7,1],[1,1]],s), skin, -1, .85, .05, leg)
  panel(mirror([[.85,3.6],[3.95,3.6],[4.25,1.4],[4.2,.35],[.85,.35]],s), '#744539', -.65, 1.2, .08, leg)
  panel(mirror([[1,3.45],[3.93,3.45],[4.03,2.85],[1,2.85]],s), gold, .54, .18, .08, leg)
  panel(mirror([[3.6,19.8],[5.4,19.8],[6.3,18],[7.5,13.5],[6.35,12.25],[4.8,13.6],[4,16.1]],s), cream, -.65, 1, -.06, arm)
  panel(mirror([[5.25,15.7],[7.1,15.25],[7.5,13.5],[6.35,12.25],[5.6,12.9]],s), '#d5a181', .42, .25, -.06, arm)
  panel(mirror([[6.1,13.35],[7.54,13.75],[8,12.45],[7.4,11.5],[6.3,12]],s), skin, .18, .55, -.06, arm)
}
panel([[-3.8,20.1],[-4.3,16],[-3.7,13],[3.7,13],[4.3,16],[3.8,20.1],[1,21],[-1,21]], cream, -1.35, 2.1, -.13)
panel([[-3.7,19.6],[-3.9,15.4],[-3.5,13.75],[3.5,13.75],[3.95,15.5],[3.7,19.6],[1.4,18.6],[-1.4,18.6]], '#a9332e', -1.9, .4, -.13)
panel([[-4,19.8],[-3.45,17.8],[-1.7,17],[-1,20.9],[1,20.9],[1.7,17],[3.7,18],[4,19.8],[4.15,15],[3.6,13.2],[-3.6,13.2],[-4.15,15]], red, .7, .68, -.13, 0, null, 'costume')
panel([[-.92,21],[-.55,19.5],[.55,19.5],[.92,21],[.74,21.75],[-.7,21.75]], cream, 1.42, .23)
panel([[-.84,21.58],[.72,21.69],[.93,21.03],[.51,20.65],[.22,19.63],[-.21,19.62],[.05,20.74],[.6,21.14],[-.78,21.23]], '#e9b46e', 1.69, .15)
panel([[-4.3,14.7],[-3.4,13.6],[3.4,13.6],[4.35,14.7],[3.6,15.3],[-3.6,15.3]], '#826046', 1.1, .65, -.15)
panel(oval(0,14.55,1.02,.75), gold, 1.74, .2)
panel(oval(.05,14.55,.43,.43), '#4a9391', 1.96, .18)
panel([[-3.2,13.8],[-4.8,10.2],[-6.1,7],[-3.6,7.2],[-1.8,6.45],[0,7],[1.8,6.45],[3.6,7.2],[6.1,7],[4.8,10.2],[3.2,13.8]], '#e9c18a', -1.6, 2.3, -.32)
for (const s of [-1,1]) {
  panel(mirror([[.12,13.6],[2.9,13.6],[5.32,7.55],[3.4,7.8],[1.4,7.25]],s), '#9d332d', -2.12, .42, -.31)
  panel(mirror([[1.05,12.6],[1.6,12.2],[3.5,8.45],[2.94,8.55],[1.53,11.5]],s), gold, -2.3, .18, -.31)
  panel(mirror([[.18,13.7],[2.8,13.7],[5.3,7.4],[3.2,7.7],[1.3,7.1]],s), s<0 ? '#d24734' : '#a72d2c', .58, .8, -.31, 0, null, 'costume')
  panel(mirror([[.93,13],[1.52,12.45],[3.5,8.3],[2.94,8.4],[1.48,11.65]],s), gold, 1.4, .18, -.31)
  panel(mirror([[.9,10.2],[1.7,10.55],[2.05,10.2],[1.86,9.85],[1.26,9.74]],s), '#f6cf79', 1.57, .13, -.31)
}
const hinges = [8, 19.8, 29].map(y => Number(chibiHeight(y).toFixed(3)))
process.stdout.write(JSON.stringify({version:2,size:36,resolution:64,surfaceRevision:6,style:'papercraft',vertices,indices,joints,hinges}))

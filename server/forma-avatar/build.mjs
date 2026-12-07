import { readFileSync } from 'node:fs'
import { loadForma } from 'forma-3d'
import { BufferGeometry, Float32BufferAttribute, MathUtils, Vector2, ShapeUtils } from 'three'

const { solid, size, maps } = JSON.parse(readFileSync(0, 'utf8'))
const slices = Array.from({ length: size }, () => [])
for (let i = 0; i < solid.length; i += 3) {
  slices[solid[i + 1]].push([solid[i], solid[i + 2]])
}
const start = slices.findIndex(slice => slice.length >= 4)
const end = slices.findLastIndex(slice => slice.length >= 4)
if (start < 0 || end - start < 20) throw new Error('Avatar silhouette is incomplete')

const sides = 40
const number = value => Number(value.toFixed(3))
const rings = []
for (let row = start; row <= end; row++) {
  const points = slices.slice(Math.max(start, row - 1), Math.min(end + 1, row + 2)).flat()
  const center = [0, 0]
  for (const [x, z] of points) {
    center[0] += x / points.length
    center[1] += z / points.length
  }
  const radii = Array(sides).fill(.5)
  const low = [Infinity, Infinity], high = [-Infinity, -Infinity]
  for (const [x, z] of points) {
    low[0] = Math.min(low[0], x)
    low[1] = Math.min(low[1], z)
    high[0] = Math.max(high[0], x)
    high[1] = Math.max(high[1], z)
    const dx = x - center[0], dz = center[1] - z
    const angle = Math.atan2(dz, dx)
    const spoke = (Math.round(angle * sides / (2 * Math.PI)) + sides) % sides
    radii[spoke] = Math.max(radii[spoke], Math.hypot(dx, dz) + .45)
  }
  for (let i = 0; i < center.length; i++) {
    center[i] = MathUtils.lerp(center[i], (low[i] + high[i]) / 2, .65)
  }
  const radiiXZ = [0, 1].map(i => (high[i] - low[i] + 1) / 2)
  rings.push({ row, center, radii, radiiXZ })
}
const profiles = rings.map(({ row }, i) => {
  const ringAt = offset => rings[MathUtils.clamp(i + offset, 0, rings.length - 1)]
  const smooth = fn => (fn(ringAt(-2)) + 4 * fn(ringAt(-1)) + 6 * fn(ringAt(0)) + 4 * fn(ringAt(1)) + fn(ringAt(2))) / 16
  const cx = smooth(ring => ring.center[0]), cz = smooth(ring => ring.center[1])
  const profile = Array.from({ length: sides }, (_, spoke) => {
    const angle = spoke * Math.PI * 2 / sides
    const x = Math.cos(angle), z = Math.sin(angle)
    const r = smooth(({ radii, radiiXZ: [rx, rz] }) => {
      const local = (radii[(spoke + sides - 1) % sides] + 2 * radii[spoke] + radii[(spoke + 1) % sides]) / 4
      const ellipse = 1 / Math.hypot(x / rx, z / rz)
      return MathUtils.lerp(ellipse, local, .20)
    })
    return [number(cx + x * r), number(-cz + z * r)]
  })
  return [row, profile]
})

const session = (await loadForma()).createSession()
let obj
try {
  // The captured front (+Z) becomes -Y in Forma's Z-up coordinates.
  const sections = profiles.map(([row, profile]) => `(${row},[${profile.map(([x, y]) => `(${x},${y})`).join(',')}])`)
  const code = `avatar = loft([${sections.join(',')}],segs=${sides}) | smooth(angle=65)`
  const result = session.eval(code, { strict: true })
  if (!result.ok) throw new Error(result.text)
  const shape = session.invariants('avatar')
  if (!shape.watertight || shape.non_manifold_edges) throw new Error('Forma returned an open avatar')
  obj = new TextDecoder().decode(session.exportBytes('obj', { part: 'avatar' }))
} finally {
  session.free()
}

const positions = [], indices = []
for (const line of obj.split(/\r?\n/)) {
  const [kind, ...fields] = line.trim().split(/\s+/)
  if (kind === 'v') {
    const [x, y, z] = fields.map(Number)
    positions.push(x, z, -y)
  } else if (kind === 'f') {
    const face = fields.map(field => Number(field.split('/')[0]) - 1)
    if (face.length > 4) {
      const contour = face.map(index => new Vector2(positions[index * 3], positions[index * 3 + 2]))
      const clockwise = ShapeUtils.isClockWise(contour)
      for (const [a, b, c] of ShapeUtils.triangulateShape(contour, [])) {
        const reverse = ShapeUtils.isClockWise([contour[a], contour[b], contour[c]]) !== clockwise
        indices.push(face[a], face[reverse ? c : b], face[reverse ? b : c])
      }
    } else {
      for (let i = 1; i + 1 < face.length; i++) indices.push(face[0], face[i], face[i + 1])
    }
  }
}
if (!positions.length || !indices.length) throw new Error('Forma produced an empty mesh')
const geometry = new BufferGeometry()
geometry.setIndex(indices)
geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
geometry.computeVertexNormals()
const normals = geometry.getAttribute('normal')

function sample(view, column, row) {
  const x = Math.round(Math.max(0, Math.min(size - 1, column)))
  const y = Math.round(Math.max(0, Math.min(size - 1, row)))
  for (let radius = 0; radius <= 5; radius++) {
    for (let dy = -radius; dy <= radius; dy++) {
      const span = radius - Math.abs(dy)
      for (const dx of span ? [-span, span] : [0]) {
        const xx = x + dx, yy = y + dy
        if (xx < 0 || xx >= size || yy < 0 || yy >= size) continue
        const rgb = maps[view][yy * size + xx]
        if (rgb >= 0) return rgb
      }
    }
  }
  return -1
}

const vertices = []
for (let i = 0; i < positions.length / 3; i++) {
  const [x, y, z] = positions.slice(i * 3, i * 3 + 3)
  const nx = normals.getX(i), ny = normals.getY(i), nz = normals.getZ(i)
  const row = size - 1 - y
  const forward = nz >= 0, right = nx >= 0
  const front = sample(forward ? 0 : 1, forward ? x : size - 1 - x, row)
  const side = sample(right ? 3 : 2, right ? z : size - 1 - z, row)
  const a = front < 0 ? side : front
  const b = side < 0 ? front : side
  const blend = MathUtils.smoothstep(Math.abs(nz) / Math.max(.001, Math.abs(nx) + Math.abs(nz)), .23, .68)
  const rgb = [16, 8, 0].map(shift => a < 0 ? .38
    : (((a >> shift) & 255) * (front < 0 ? 0 : side < 0 ? 1 : blend)
      + ((b >> shift) & 255) * (front < 0 ? 1 : side < 0 ? 0 : 1 - blend)) / 255)
  vertices.push(...[(x + .5) * 36 / size, (y - start) * 36 / (end - start), (z + .5) * 36 / size,
    nx, ny, nz, ...rgb].map(number))
}
process.stdout.write(JSON.stringify({ version: 2, size: 36, resolution: size, surfaceRevision: 2,
  engine: 'forma', vertices, indices }))

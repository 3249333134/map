import { readFileSync } from 'node:fs'
import * as THREE from 'three'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js'
import { Rig } from './rig-kit.mjs'

const { solid, size, maps } = JSON.parse(readFileSync(0, 'utf8'))
const padding = 4
const count = size + 2 * padding
const strideY = count, strideZ = count * count
const material = new THREE.MeshStandardMaterial({ vertexColors: true })
const field = new MarchingCubes(count, material, false, false, 40000)
const indexOf = (x, y, z) => (x + padding) + (y + padding) * strideY + (z + padding) * strideZ
for (let i = 0; i < solid.length; i += 3) field.field[indexOf(solid[i], solid[i + 1], solid[i + 2])] = 1

// Blur occupancy independently from color so thin horizontal steps become curves.
let density = field.field
for (const step of [1, strideY, strideZ, strideY]) {
  const next = new Float32Array(density.length)
  for (let z = 2; z < count - 2; z++) {
    for (let y = 2; y < count - 2; y++) {
      for (let x = 2; x < count - 2; x++) {
        const i = x + y * strideY + z * strideZ
        next[i] = (density[i - 2 * step] + 4 * density[i - step] + 6 * density[i]
          + 4 * density[i + step] + density[i + 2 * step]) / 16
      }
    }
  }
  density = next
}
field.field.set(density)
field.isolation = .43
field.update()
if (!field.count || field.count >= 120000) throw new Error('Surface exceeds the map avatar budget')

function sample(view, column, row) {
  const x = Math.round(THREE.MathUtils.clamp(column, 0, size - 1))
  const y = Math.round(THREE.MathUtils.clamp(row, 0, size - 1))
  for (let radius = 0; radius <= 3; radius++) {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (Math.abs(dx) + Math.abs(dy) !== radius) continue
        const xx = x + dx, yy = y + dy
        if (xx < 0 || xx >= size || yy < 0 || yy >= size) continue
        const rgb = maps[view][yy * size + xx]
        if (rgb >= 0) return rgb
      }
    }
  }
  return -1
}

const positions = [], normals = [], colors = []
const normal = new THREE.Vector3()
const grid = value => (value + 1) * count / 2 - padding
for (let i = 0; i < field.count * 3; i += 3) {
  const x = grid(field.positionArray[i]), y = grid(field.positionArray[i + 1]), z = grid(field.positionArray[i + 2])
  normal.fromArray(field.normalArray, i).normalize()
  const row = size - 1 - y
  const forward = normal.z >= 0
  const right = normal.x >= 0
  const main = sample(forward ? 0 : 1, forward ? x : size - 1 - x, row)
  const profile = sample(right ? 3 : 2, right ? z : size - 1 - z, row)
  const blend = main < 0 ? 0 : profile < 0 ? 1 : THREE.MathUtils.smoothstep(Math.abs(normal.z) / Math.max(.01, Math.abs(normal.z) + Math.abs(normal.x)), .25, .75)
  const a = main < 0 ? profile : main
  const b = profile < 0 ? main : profile
  for (const shift of [16, 8, 0]) {
    colors.push(a < 0 ? .38 : (((a >> shift) & 255) * blend + ((b >> shift) & 255) * (1 - blend)) / 255)
  }
  positions.push((x + .5) * 36 / size, Math.max(0, y + .5) * 36 / size, (z + .5) * 36 / size)
  normals.push(normal.x, normal.y, normal.z)
}

const geometry = new THREE.BufferGeometry()
geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
const rig = new Rig()
rig.part(rig.bone('root'), 'character', geometry)
rig.finalize({ name: 'map-character', rest: {}, materials: { character: material } })
const surface = mergeVertices(rig.meshes[0].geometry)
const vertices = []
const attributes = ['position', 'normal', 'color'].map(name => surface.getAttribute(name))
for (let i = 0; i < attributes[0].count; i++) {
  for (const attr of attributes) {
    vertices.push(...[attr.getX(i), attr.getY(i), attr.getZ(i)].map(value => Number(value.toFixed(3))))
  }
}
if (vertices.length > 220000) throw new Error('Surface exceeds the map avatar budget')
process.stdout.write(JSON.stringify({ version: 2, size: 36, resolution: size, surfaceRevision: 1,
  vertices, indices: Array.from(surface.index.array) }))

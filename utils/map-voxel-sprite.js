const { FACES } = require('./voxel-avatar')

const WIDTH = 112
const HEIGHT = 128
const FEET = 98
const YAWS = { front: 0.57, right: 1.04, back: Math.PI + 0.57, left: -1.04 }
const BLENDER_YAWS = { front: .12, right: Math.PI / 2, back: Math.PI + .12, left: -Math.PI / 2 }
const PAPER_YAWS = { front: .24, right: .69, back: Math.PI + .38, left: -.69 }
const WALK_FRAMES = 12
const WALK_SETTLE_FRAME = WALK_FRAMES
const FLAT_LEG = [0, 0]

function footPose(phase) {
  const contact = .6
  if (phase < contact) return { forward: .5 - phase / contact, lift: 0 }
  const swing = (phase - contact) / (1 - contact)
  return {
    forward: -.5 + swing * swing * (3 - 2 * swing),
    lift: Math.sin(swing * Math.PI) ** 2
  }
}

function legRig(foot, stride) {
  const hip = 11
  const shin = 5.5
  const thighAngle = foot.forward * stride * .9 + foot.lift * .30
  const shinAngle = thighAngle - foot.lift * .95
  const thigh = [Math.cos(thighAngle), Math.sin(thighAngle)]
  const calf = [Math.cos(shinAngle), Math.sin(shinAngle)]
  const kneeY = hip - shin * thigh[0]
  const kneeZ = shin * thigh[1]
  const soleY = kneeY - shin * calf[0]
  return (height, depth) => {
    const lower = height < shin
    const distance = (lower ? shin : hip) - height
    const [c, s] = lower ? calf : thigh
    const y = (lower ? kneeY : hip) - distance * c + depth * s
    const z = (lower ? kneeZ : 0) + distance * s + depth * c
    const weight = Math.min(1, Math.max(0, (hip + 2 - height) / 6))
    const contact = height < shin ? (1 - height / shin) * (foot.lift * 3.5 - soleY) : 0
    return [(y - height + contact) * weight, (z - depth) * weight]
  }
}

function edge(a, b, x, y) {
  return (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])
}

function paintTriangle(pixels, depth, a, b, c, color, width, height, colorB = color, colorC = color) {
  const area = edge(a, b, c[0], c[1])
  if (Math.abs(area) < 0.001) return
  const minX = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])))
  const maxX = Math.min(width - 1, Math.ceil(Math.max(a[0], b[0], c[0])))
  const minY = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])))
  const maxY = Math.min(height - 1, Math.ceil(Math.max(a[1], b[1], c[1])))
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const u = edge(b, c, x + 0.5, y + 0.5) / area
      const v = edge(c, a, x + 0.5, y + 0.5) / area
      const w = 1 - u - v
      if (Math.min(u, v, w) < -0.00001) continue
      const z = u * a[2] + v * b[2] + w * c[2]
      const i = y * width + x
      if (z <= depth[i]) continue
      depth[i] = z
      pixels[i * 4] = u * color[0] + v * colorB[0] + w * colorC[0]
      pixels[i * 4 + 1] = u * color[1] + v * colorB[1] + w * colorC[1]
      pixels[i * 4 + 2] = u * color[2] + v * colorB[2] + w * colorC[2]
      pixels[i * 4 + 3] = 255
    }
  }
}

function rasterize(pixels, model, { facing = 'front', action = 'idle', frame = 0, pitch = 'low', orbit, pixelScale = 1 } = {}) {
  const vivid = model.engine === 'blender' && model.surfaceRevision >= 2
  const yaw = orbit?.yaw ?? (model.style === 'papercraft' ? PAPER_YAWS[facing]
    : vivid ? BLENDER_YAWS[facing] : model.portrait && facing === 'front' ? 0.7 : YAWS[facing])
  const cx = Math.cos(yaw), sx = Math.sin(yaw)
  const angle = orbit?.pitch ?? (pitch === 'high' ? 0.68 : 0.24)
  const cy = Math.cos(angle), sy = Math.sin(angle)
  const center = model.size / 2
  const walking = action === 'walk'
  const settling = walking && frame === WALK_SETTLE_FRAME
  const phase = settling ? 0 : (frame % WALK_FRAMES) / WALK_FRAMES
  const left = footPose(phase), right = footPose((phase + .5) % 1)
  const stride = settling ? .18 : 1
  const rig = walking && model.engine === 'blender' ? [legRig(left, stride), legRig(right, stride)] : null
  const roll = Math.sin(phase * 2 * Math.PI) * stride
  const attacking = action === 'attack' ? [0, -.75, 1, .35][frame % 4] : 0
  const bob = walking ? .65 - Math.cos(phase * 4 * Math.PI) * .65 : [0, .45, .8, .45][frame % 4]
  const width = WIDTH * pixelScale, heightPixels = HEIGHT * pixelScale
  const depth = new Float32Array(width * heightPixels).fill(-Infinity)
  const camera = (x, y, z) => {
    const front = -sx * x + cx * z
    return [cx * x + sx * z, cy * y - sy * front, sy * y + cy * front]
  }
  const project = ([dx, dy, dz], x, y, z) => {
    const lateral = x + dx - center
    const height = y + dy
    const legSide = Math.max(-1, Math.min(1, lateral / 2))
    const legWeight = walking && !rig ? Math.max(0, 1 - height / 17) : 0
    const leftWeight = (1 - legSide) / 2
    const swing = leftWeight * left.lift + (1 - leftWeight) * right.lift
    const step = (leftWeight * left.forward + (1 - leftWeight) * right.forward) * stride
    const lift = settling ? 0 : legWeight * swing * 4.4
    const knee = settling || rig ? 0 : Math.max(0, 1 - Math.abs(height - 7) / 6) * swing * 1.9
    const arm = walking ? Math.max(0, 1 - Math.abs(height - 16) / 8)
      * Math.min(1, Math.max(0, (Math.abs(lateral) - 4) / 5)) * step : 0
    const torso = walking ? Math.max(0, 1 - Math.abs(height - 19) / 13) : 0
    const reach = action === 'highFive' ? [0, .55, 1, .28][frame % 4]
      * Math.max(0, 1 - Math.abs(height - 14) / 8) * Math.min(1, Math.max(0, (-lateral - 3) / 5)) : 0
    const strike = attacking * Math.max(0, 1 - Math.abs(height - 15) / 12)
      * Math.min(1, Math.max(0, (lateral - 2) / 6))
    const depthOffset = z + dz - center
    const [legY, legZ] = rig && height < 13 ? rig[lateral < 0 ? 0 : 1](height, depthOffset) : FLAT_LEG
    const [screenX, screenY, towardCamera] = camera(
      lateral + torso * roll * 1.2 - reach * 2 - strike * 6,
      height + bob * Math.min(1, height / 12) + lift + reach * 10 + Math.abs(strike) * 5 + legY,
      depthOffset + legWeight * step * 12 + (walking ? knee : 0) - arm * 9 + legZ
        + torso * roll * lateral * .1 + reach * 5 + strike * 8
    )
    if (orbit) return [width / 2 + screenX * 2 * pixelScale, heightPixels / 2 - (screenY - cy * center) * 2 * pixelScale, towardCamera]
    return [WIDTH / 2 + screenX * 2.17, FEET - screenY * 2.17, towardCamera]
  }
  const lightByFace = FACES.map(face => {
    const [x, y, z] = camera(...face[4])
    return 0.57 + 0.49 * Math.max(0, -0.46 * x + 0.75 * y + 0.47 * z)
  })
  if (model.version === 2) {
    const origin = [0, 0, 0]
    const vertices = []
    const colors = []
    const paper = model.style === 'papercraft'
    const [hip, shoulder, ribbon] = model.hinges || [8, 19.8, 29]
    const paperBeat = Math.sin(phase * Math.PI * 2)
    const liftHand = action === 'highFive' ? [0, .48, 1.4, .55][frame % 4] : 0
    const hinges = [
      [0, 0, 0], [hip, 0, walking ? -left.forward * stride : 0],
      [hip, 0, walking ? -right.forward * stride : 0],
      [shoulder, 0, walking ? left.forward * stride * .83 : liftHand],
      [shoulder, 0, walking ? right.forward * stride * .83 : 0],
      [ribbon, -3.4, walking ? paperBeat * .19 * stride : Math.sin(frame * Math.PI / 2) * .09]
    ].map(([y, z, angle]) => [y, z + center, Math.cos(angle), Math.sin(angle)])
    for (let i = 0; i < model.vertices.length; i += 9) {
      let [x, y, z, nx, ny, nz, red, green, blue] = model.vertices.slice(i, i + 9)
      if (paper) {
        const [py, pz, c, s] = hinges[model.joints[i / 9]]
        const dy = y - py, dz = z - pz
        y = py + dy * c - dz * s
        z = pz + dy * s + dz * c
        const projectedNormalY = ny * c - nz * s
        nz = ny * s + nz * c
        ny = projectedNormalY
        const [screenX, screenY, d] = camera(x - center, y, z - center)
        vertices.push(orbit
          ? [width / 2 + screenX * 2 * pixelScale, heightPixels / 2 - (screenY - cy * center) * 2 * pixelScale, d]
          : [WIDTH / 2 + screenX * 2.17, FEET - screenY * 2.17, d])
      } else vertices.push(project(origin, x, y, z))
      const normal = camera(nx, ny, nz)
      const ambient = vivid ? .90 : .82
      const diffuse = Math.max(0, -0.46 * normal[0] + 0.75 * normal[1] + 0.47 * normal[2])
      const light = ambient + (1 - ambient) * diffuse
      colors.push([red * light * 255, green * light * 255, blue * light * 255])
    }
    for (let i = 0; i < model.indices.length; i += 3) {
      const a = model.indices[i], b = model.indices[i + 1], c = model.indices[i + 2]
      paintTriangle(pixels, depth, vertices[a], vertices[b], vertices[c], colors[a], width, heightPixels, colors[b], colors[c])
    }
    return
  }
  for (const [x, y, z, dir, rgb] of model.faces) {
    const face = FACES[dir]
    const light = lightByFace[dir]
    const color = [(rgb >> 16) * light, ((rgb >> 8) & 255) * light, (rgb & 255) * light]
    const a = project(face[0], x, y, z)
    const b = project(face[1], x, y, z)
    const c = project(face[2], x, y, z)
    const d = project(face[3], x, y, z)
    paintTriangle(pixels, depth, a, b, c, color, width, heightPixels)
    paintTriangle(pixels, depth, a, c, d, color, width, heightPixels)
  }
}

function drawVoxelSprite(canvas, model, pose) {
  canvas.width = WIDTH
  canvas.height = HEIGHT
  const context = canvas.getContext('2d')
  context.clearRect(0, 0, WIDTH, HEIGHT)
  const image = context.getImageData(0, 0, WIDTH, HEIGHT)
  rasterize(image.data, model, pose)
  for (let y = FEET - 9; y <= FEET + 13; y++) {
    for (let x = WIDTH / 2 - 24; x <= WIDTH / 2 + 36; x++) {
      const index = (y * WIDTH + x) * 4
      if (image.data[index + 3]) continue
      const ground = Math.max(0, 1 - ((x - WIDTH / 2 - 9) / 28) ** 2 - ((y - FEET - 2) / 10) ** 2)
      const contact = Math.max(0, 1 - ((x - WIDTH / 2) / 16) ** 2 - ((y - FEET) / 5) ** 2)
      image.data[index] = 34
      image.data[index + 1] = 28
      image.data[index + 2] = 24
      image.data[index + 3] = 67 * ground ** 2 + 55 * contact
    }
  }
  context.putImageData(image, 0, 0)
}

module.exports = { WIDTH, HEIGHT, FEET, WALK_FRAMES, WALK_SETTLE_FRAME, drawVoxelSprite, rasterize }

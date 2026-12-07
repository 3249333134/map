const { alphaBounds, spriteRow, originalRow } = require('./map-avatar-art')
const { FACES } = require('./voxel-avatar')

const SIZE = 36

function portraitVolume(data, width, height) {
  const bounds = alphaBounds(data, width, height)
  if (!bounds) return null
  const texture = new Int32Array(SIZE * SIZE).fill(-1)
  const stride = Math.min(33, Math.max(13, Math.round(SIZE * bounds.width / bounds.height * 1.28)))
  for (let y = 0; y < SIZE; y++) {
    const progress = originalRow((y + .5) / SIZE)
    const row = spriteRow(progress)
    const span = Math.max(1, Math.round(stride * row.width))
    const left = Math.floor((SIZE - span) / 2)
    const sy = bounds.y + Math.floor(bounds.height * progress)
    for (let col = 0; col < span; col++) {
      const sx = bounds.x + Math.floor(bounds.width * (col + .5) / span)
      const i = (sy * width + sx) * 4
      if (data[i + 3] >= 96) texture[(SIZE - 1 - y) * SIZE + left + col] = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2]
    }
  }
  const voxels = new Int32Array(SIZE ** 3).fill(-1)
  const at = (x, y, z) => (y * SIZE + x) * SIZE + z
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE;) {
      if (texture[y * SIZE + x] < 0) { x++; continue }
      let end = x + 1
      while (end < SIZE && texture[y * SIZE + end] >= 0) end++
      const length = end - x
      const radius = Math.min(y >= 19 ? 9 : 6, Math.max(1, length * .44))
      for (; x < end; x++) {
        const lateral = (x + .5 - end + length / 2) / (length / 2)
        const depth = Math.max(1, Math.round(radius * Math.sqrt(1 - lateral ** 2)))
        for (let z = 18 - depth; z < 18 + depth; z++) voxels[at(x, y, z)] = texture[y * SIZE + x]
      }
    }
  }
  const hair = [...texture.subarray(30 * SIZE)].filter(color => color >= 0).sort((a, b) => a - b)
  const rearHair = hair[Math.floor(hair.length / 2)]
  const faces = []
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      for (let z = 0; z < SIZE; z++) {
        const color = voxels[at(x, y, z)]
        if (color < 0) continue
        for (let dir = 0; dir < FACES.length; dir++) {
          const [dx, dy, dz] = FACES[dir][4]
          const xx = x + dx, yy = y + dy, zz = z + dz
          if (xx >= 0 && xx < SIZE && yy >= 0 && yy < SIZE && zz >= 0 && zz < SIZE && voxels[at(xx, yy, zz)] >= 0) continue
          faces.push([x, y, z, dir, dir === 1 && y >= 21 && rearHair !== undefined ? rearHair : color])
        }
      }
    }
  }
  return faces.length ? { size: SIZE, faces, portrait: true } : null
}

module.exports = { portraitVolume }

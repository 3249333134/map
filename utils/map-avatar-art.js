const WIDTH = 96
const HEIGHT = 112
const FEET = 105
const HEAD = .32
const CHIBI_HEAD = .46

function alphaBounds(data, width, height) {
  let left = width, right = -1, top = height, bottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < 110) continue
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
  }
  return right > left && bottom > top ? { x: left, y: top, width: right - left + 1, height: bottom - top + 1 } : null
}

function spriteRow(row) {
  // Enlarge the head and shorten the lower body with a smooth change at the shoulders.
  const shoulderMix = Math.max(0, Math.min(1, (row - .22) / .25))
  const width = 1 - .23 * shoulderMix * shoulderMix * (3 - 2 * shoulderMix)
  const height = row <= HEAD ? row * CHIBI_HEAD / HEAD : CHIBI_HEAD + (row - HEAD) * (1 - CHIBI_HEAD) / (1 - HEAD)
  return { width, height }
}

function addRelief(ctx) {
  const front = ctx.getImageData(0, 0, WIDTH, HEIGHT)
  const volume = ctx.getImageData(0, 0, WIDTH, HEIGHT)
  for (let depth = 7; depth > 0; depth--) {
    const dx = depth, dy = -Math.ceil(depth * .74)
    const shade = .76 - depth * .016
    for (let y = -dy; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH - dx; x++) {
        const source = (y * WIDTH + x) * 4
        const target = ((y + dy) * WIDTH + x + dx) * 4
        if (front.data[source + 3] < 96 || front.data[target + 3] >= 96) continue
        for (let channel = 0; channel < 3; channel++) {
          volume.data[target + channel] = front.data[source + channel] * shade
        }
        volume.data[target + 3] = front.data[source + 3]
      }
    }
  }
  ctx.putImageData(volume, 0, 0)
}

function buildAvatarArt(canvas, image, action = 'idle', frame = 0, pitch = 'low') {
  const sampling = Math.min(1, 256 / Math.max(image.width, image.height))
  canvas.width = Math.max(1, Math.round(image.width * sampling))
  canvas.height = Math.max(1, Math.round(image.height * sampling))
  let ctx = canvas.getContext('2d')
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  const bounds = alphaBounds(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)
  if (!bounds) return false

  canvas.width = WIDTH
  canvas.height = HEIGHT
  ctx = canvas.getContext('2d')
  ctx.imageSmoothingEnabled = false
  const count = 96
  const bodyWidth = Math.min(86, Math.max(45, 99 * bounds.width / bounds.height * 1.27))
  const stride = action === 'walk' ? [1, .35, -1, -.35][frame] : 0
  const bob = action === 'walk' ? [0, 4, 0, 4][frame] : [0, 2, 3, 1][frame]
  for (let y = 0; y < count; y++) {
    const progress = y / count
    const row = spriteRow(progress)
    const next = spriteRow((y + 1) / count)
    const top = Math.round(FEET - (1 - row.height) * (count - bob))
    const bottom = Math.round(FEET - (1 - next.height) * (count - bob))
    if (bottom <= top) continue
    const width = Math.round(bodyWidth * row.width)
    const left = Math.round((WIDTH - width) / 2)
    const sy = (bounds.y + bounds.height * progress) / sampling
    const sh = bounds.height / count / sampling
    const sx = bounds.x / sampling
    const sw = bounds.width / sampling
    if (stride && progress > .68) {
      const step = (progress - .68) / .32 * stride
      const half = Math.floor(width / 2)
      ctx.drawImage(image, sx, sy, sw / 2, sh,
        left - Math.round(step * 6), top - Math.round(Math.max(0, step) * 8), half, bottom - top)
      ctx.drawImage(image, sx + sw / 2, sy, sw / 2, sh,
        left + half + Math.round(step * 5), top - Math.round(Math.max(0, -step) * 8), width - half, bottom - top)
    } else {
      ctx.drawImage(image, sx, sy, sw, sh, left + Math.round(stride * (1 - progress) * 3), top, width, bottom - top)
    }
  }
  ctx.globalCompositeOperation = 'source-atop'
  const light = ctx.createLinearGradient(18, 8, 78, 96)
  light.addColorStop(0, 'rgba(255,239,202,.22)')
  light.addColorStop(.54, 'rgba(255,239,202,0)')
  light.addColorStop(1, 'rgba(34,28,55,.19)')
  ctx.fillStyle = light
  ctx.fillRect(0, 0, WIDTH, HEIGHT)
  if (pitch === 'high') addRelief(ctx)
  ctx.globalCompositeOperation = 'destination-over'
  for (const [radius, alpha] of [[18, .09], [14, .13], [10, .16]]) {
    ctx.beginPath()
    ctx.ellipse(WIDTH / 2, FEET + 1, radius, radius / 4, 0, 0, 2 * Math.PI)
    ctx.fillStyle = `rgba(33,30,28,${alpha})`
    ctx.fill()
  }
  return true
}

function originalRow(row) {
  return row <= CHIBI_HEAD ? row * HEAD / CHIBI_HEAD : HEAD + (row - CHIBI_HEAD) * (1 - HEAD) / (1 - CHIBI_HEAD)
}

module.exports = { alphaBounds, spriteRow, originalRow, buildAvatarArt }

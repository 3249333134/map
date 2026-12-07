const EMOJIS = [
  { value: '❤️', label: '爱心' }, { value: '🐥', label: '小鸡' }, { value: '🌼', label: '小花' },
  { value: '🍰', label: '蛋糕' }, { value: '🍅', label: '番茄' }, { value: '✨', label: '闪光' }
]
const LIMIT = 80
const EFFECT_DURATION = 1080

function append(draft, value) {
  const separator = draft && !/\s$/.test(draft) ? ' ' : ''
  const combined = draft + separator + value
  return combined.length <= LIMIT ? combined : null
}

function particles(text) {
  const emojis = EMOJIS.map(({ value }) => ({ value, position: text.indexOf(value) }))
    .filter(item => item.position >= 0).sort((a, b) => a.position - b.position).slice(0, 3)
  const trajectories = [[-56, -72, -24], [54, -66, 24], [-32, -96, -12], [36, -91, 16], [-8, -110, -8], [10, -79, 10]]
  return trajectories.slice(0, emojis.length * 2).map(([x, y, rotation], index) => ({
    id: index, value: emojis[index % emojis.length].value,
    style: `--drift-x:${x}px;--rise-y:${y}px;--turn:${rotation}deg;--delay:${index * 26}ms;--size:${index % 2 ? 20 : 27}px;`
  }))
}

function screenPoint(map, point, width, height, { accept = () => true, fallbackCamera } = {}) {
  const north = latitude => Math.asinh(Math.tan(latitude * Math.PI / 180))
  const offset = longitude => ((longitude - point.longitude + 540) % 360) - 180
  const valid = result => Number.isFinite(result?.x) && Number.isFinite(result?.y) && accept(result)
  const fromCamera = camera => {
    if (!Number.isFinite(camera?.scale) || camera.scale <= 0) return null
    const world = 256 * 2 ** camera.scale
    return {
      x: width / 2 - offset(camera.longitude) * world / 360,
      y: height / 2 - (north(point.latitude) - north(camera.latitude)) * world / (2 * Math.PI)
    }
  }
  return new Promise(resolve => {
    let settled = false
    const finish = result => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const fallback = () => {
      const bound = fromCamera(fallbackCamera)
      finish(valid(bound) ? bound : null)
    }
    const timer = setTimeout(fallback, 180)
    const fromCenter = () => {
      if (!map?.getCenterLocation || !map?.getScale) { fallback(); return }
      map.getCenterLocation({
        success: center => map.getScale({
          success: ({ scale }) => {
            const result = fromCamera({ ...center, scale })
            if (valid(result)) finish(result)
            else fallback()
          },
          fail: fallback
        }),
        fail: fallback
      })
    }
    const fromRegion = () => {
      if (!map?.getRegion) { fromCenter(); return }
      map.getRegion({
        success: ({ southwest, northeast }) => {
          if (!southwest || !northeast) { fromCenter(); return }
          const west = offset(southwest.longitude)
          const east = offset(northeast.longitude)
          const south = north(southwest.latitude)
          const upper = north(northeast.latitude)
          const result = { x: -west / (east - west) * width, y: (upper - north(point.latitude)) / (upper - south) * height }
          if (valid(result)) finish(result)
          else fromCenter()
        },
        fail: fromCenter
      })
    }
    if (!map?.toScreenLocation) { fromRegion(); return }
    map.toScreenLocation({
      latitude: point.latitude, longitude: point.longitude,
      success: result => {
        if (valid(result)) finish({ x: result.x, y: result.y })
        else fromRegion()
      },
      fail: fromRegion
    })
  })
}

module.exports = { EMOJIS, LIMIT, EFFECT_DURATION, append, particles, screenPoint }

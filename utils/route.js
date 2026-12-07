// 足迹轨迹的实际路径：调用公开的 OSRM 步行路网服务，把折线点连成真实道路路径。
// 服务不可用（离线、域名未配置）时退化为点位直连，保证卡片仍能显示。
const ROUTE_SERVER = 'https://router.project-osrm.org'
const TRACK_CACHE = new Map()
const SAMPLE_LIMIT = 24

function cacheKey(points) {
  return points.map(point => `${point.latitude.toFixed(5)},${point.longitude.toFixed(5)}`).join(';')
}

function normalize(points) {
  return (points || [])
    .filter(point => Number.isFinite(point?.latitude) && Number.isFinite(point?.longitude))
    .map(point => ({ latitude: point.latitude, longitude: point.longitude }))
}

function simplified(points) {
  if (points.length <= SAMPLE_LIMIT) return points
  const step = (points.length - 1) / (SAMPLE_LIMIT - 1)
  const result = []
  for (let index = 0; index < SAMPLE_LIMIT; index += 1) result.push(points[Math.round(index * step)])
  return result
}

// 返回 { path, stops }：path 是真实道路路径，stops 是服务吸附到路网后的打卡点坐标。
// 用 stops 画标记，才能和路径完全对齐。
async function walkingTrack(points) {
  const input = normalize(points)
  if (input.length < 2) return { path: input, stops: input }
  const key = cacheKey(input)
  if (TRACK_CACHE.has(key)) return TRACK_CACHE.get(key)
  if (typeof wx === 'undefined' || typeof wx.request !== 'function') return { path: input, stops: input }
  const coordinates = simplified(input).map(point => `${point.longitude},${point.latitude}`).join(';')
  try {
    const response = await new Promise((resolve, reject) => wx.request({
      url: `${ROUTE_SERVER}/route/v1/foot/${coordinates}?overview=full&geometries=geojson`,
      timeout: 8000,
      success: resolve,
      fail: reject
    }))
    const result = response?.data?.routes?.[0]
    const geometry = result?.geometry?.coordinates
    if (response?.statusCode === 200 && Array.isArray(geometry) && geometry.length > 1) {
      const path = geometry.map(([longitude, latitude]) => ({ latitude, longitude }))
      const waypoints = (response.data.waypoints || [])
        .filter(point => Array.isArray(point?.location))
        .map(point => ({ latitude: point.location[1], longitude: point.location[0] }))
      const track = { path, stops: waypoints.length === input.length ? waypoints : input }
      TRACK_CACHE.set(key, track)
      return track
    }
  } catch (_) {}
  const fallback = { path: input, stops: input }
  TRACK_CACHE.set(key, fallback)
  return fallback
}

async function walkingRoute(points) {
  return (await walkingTrack(points)).path
}

function polylineOf(points) {
  return { points, color: '#3fae6a', width: 4, arrowLine: true }
}

module.exports = { walkingTrack, walkingRoute, polylineOf }

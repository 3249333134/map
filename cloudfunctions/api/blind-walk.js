const https = require('node:https')

function fail(code, message) {
  return Object.assign(new Error(message), { code })
}

function coordinates(point) {
  const { latitude, longitude } = point || {}
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    throw fail('INVALID', '定位坐标无效')
  }
  return `${latitude.toFixed(6)},${longitude.toFixed(6)}`
}

function fetchMap(endpoint, params) {
  const key = process.env.TENCENT_MAP_WEB_KEY
  if (!key) throw fail('WALK_CONFIG', '步行路线服务尚未配置')
  const url = new URL(endpoint, 'https://apis.map.qq.com')
  url.search = new URLSearchParams({ ...params, key }).toString()
  const unavailable = () => fail('WALK_NETWORK', '步行路线服务暂不可用，请重试')
  return new Promise((resolve, reject) => {
    const request = https.get(url, response => {
      if (response.statusCode !== 200) {
        response.resume()
        return reject(unavailable())
      }
      let raw = ''
      response.setEncoding('utf8')
      response.on('data', chunk => {
        raw += chunk
        if (raw.length > 1000000) response.destroy(unavailable())
      })
      response.on('error', () => reject(unavailable()))
      response.on('end', () => {
        try {
          const result = JSON.parse(raw)
          if (result.status === 0) resolve(result)
          else reject(unavailable())
        } catch (_) { reject(unavailable()) }
      })
    })
    request.setTimeout(4800, () => request.destroy())
    request.on('error', () => reject(unavailable()))
  })
}

function decodePolyline(encoded) {
  if (!Array.isArray(encoded) || encoded.length < 4 || encoded.length % 2 || !encoded.every(Number.isFinite)) return []
  const points = []
  let latitude = encoded[0]
  let longitude = encoded[1]
  for (let i = 0; i < encoded.length; i += 2) {
    if (i) {
      latitude += encoded[i] / 1e6
      longitude += encoded[i + 1] / 1e6
    }
    points.push({ latitude, longitude })
  }
  return points
}

async function plan(input, request = fetchMap) {
  const from = coordinates(input.from)
  const origin = coordinates(input.origin || input.from)
  const target = input.targetMeters
  if (!Number.isFinite(target) || target < 100 || target > 10000) throw fail('INVALID', '步行距离无效')

  async function leg(start, end) {
    const response = await request('/ws/direction/v1/walking/', { from: start, to: end })
    const route = response.result?.routes?.[0]
    const points = decodePolyline(route?.polyline)
    return points.length > 1 && route.distance > 0 ? { points, meters: route.distance } : null
  }

  if (input.returning === true) {
    const back = await leg(from, origin)
    if (back) return { back, meters: back.meters }
  } else {
    const parks = input.preference === 'parks'
    const radius = Math.min(4500, Math.max(240, Math.round(target * (input.roundTrip ? .56 : 1.05))))
    const boundary = `nearby(${from},${radius})`
    const keywords = parks ? ['公园', '广场'] : ['广场', '公园', '文化']
    const searches = await Promise.all(keywords.map(keyword => request('/ws/place/v1/search', {
      keyword, boundary, page_size: 14, page_index: 1
    })))
    const seen = new Set()
    const expectedLeg = target / (input.roundTrip ? 2 : 1)
    const reference = input.from
    const candidates = searches.flatMap((result, index) => (result.data || []).flatMap(item => {
      if (!item.id || !item.title || !item.location || seen.has(item.id)) return []
      seen.add(item.id)
      const { lat: latitude, lng: longitude } = item.location
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return []
      const point = { latitude, longitude }
      const distance = 111195 * Math.hypot(latitude - reference.latitude,
        (longitude - reference.longitude) * Math.cos(reference.latitude * Math.PI / 180))
      if (distance < Math.max(35, expectedLeg * .26)) return []
      return [{ point, name: item.title, park: keywords[index] === '公园', estimateError: Math.abs(distance * 1.25 - expectedLeg) }]
    }))
    candidates.sort((a, b) => (a.estimateError - (parks && a.park ? target * .16 : 0))
      - (b.estimateError - (parks && b.park ? target * .16 : 0)))
    const plans = await Promise.allSettled(candidates.slice(0, 6).map(async candidate => {
      const end = coordinates(candidate.point)
      const [outbound, back] = await Promise.all([leg(from, end), input.roundTrip ? leg(end, origin) : null])
      if (!outbound || (input.roundTrip && !back)) return null
      const meters = outbound.meters + (back?.meters || 0)
      return { outbound, back, meters, destination: { name: candidate.name }, park: candidate.park }
    }))
    const options = plans.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : [])
      .filter(option => Math.abs(option.meters - target) <= Math.max(100, target * .25))
    options.sort((a, b) => (Math.abs(a.meters - target) - (parks && a.park ? target * .15 : 0))
      - (Math.abs(b.meters - target) - (parks && b.park ? target * .15 : 0)))
    if (options.length) {
      const close = options.filter(option => (!parks || option.park === options[0].park)
        && Math.abs(option.meters - target) <= Math.abs(options[0].meters - target) + target * .05)
      return close[Math.floor(Math.random() * close.length)]
    }
    if (plans.length && plans.every(result => result.status === 'rejected')) throw plans[0].reason
  }
  throw fail('WALK_NO_ROUTE', '附近没有合适的步行路线，请调整距离或偏好后重试')
}

module.exports = { plan, decodePolyline }

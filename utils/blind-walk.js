const METERS_PER_DEGREE = 111195
const LOOK_AHEAD = 40
const OFF_ROUTE = 15

function vector(from, to) {
  return [
    (to.longitude - from.longitude) * METERS_PER_DEGREE * Math.cos(from.latitude * Math.PI / 180),
    (to.latitude - from.latitude) * METERS_PER_DEGREE
  ]
}

function distance(from, to) {
  return Math.hypot(...vector(from, to))
}

function coordinateAt(from, to, t) {
  return {
    latitude: from.latitude + (to.latitude - from.latitude) * t,
    longitude: from.longitude + (to.longitude - from.longitude) * t
  }
}

function trackOf(points) {
  const lengths = [0]
  for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + distance(points[i - 1], points[i]))
  return { points, lengths, total: lengths[lengths.length - 1] }
}

function project(track, point, cursor, step) {
  const { points, lengths } = track
  const start = Math.max(0, cursor - 20)
  const end = cursor + Math.max(40, step * 2 + 12)
  let best = { gap: Infinity, meter: cursor }
  for (let i = 1; i < points.length; i++) {
    if (lengths[i] < start) continue
    if (lengths[i - 1] > end) break
    const length = lengths[i] - lengths[i - 1]
    if (!length) continue
    const [dx, dy] = vector(points[i - 1], points[i])
    const [px, py] = vector(points[i - 1], point)
    const t = Math.max(0, (start - lengths[i - 1]) / length,
      Math.min(1, (end - lengths[i - 1]) / length, (dx * px + dy * py) / (length * length)))
    const gap = Math.hypot(px - dx * t, py - dy * t)
    if (gap < best.gap) best = { gap, meter: lengths[i - 1] + length * t }
  }
  return best
}

function pointAt(track, at) {
  const { points, lengths, total } = track
  if (at <= 0) return points[0]
  if (at >= total) return points[points.length - 1]
  const i = lengths.findIndex(value => value >= at)
  return coordinateAt(points[i - 1], points[i], (at - lengths[i - 1]) / (lengths[i] - lengths[i - 1]))
}

function visibleHint(track, cursor, lookAhead = LOOK_AHEAD) {
  if (!track || !lookAhead) return []
  // Stop short of the last coordinate, so the dashed guide does not mark the destination.
  const end = Math.min(cursor + lookAhead, track.total - 8)
  if (end <= cursor) return []
  const points = track.points.filter((_, i) => track.lengths[i] > cursor && track.lengths[i] < end)
  return [pointAt(track, cursor), ...points, pointAt(track, end)]
}

function directionOfHint(points) {
  for (let i = 1; i < points.length; i++) {
    const [east, north] = vector(points[i - 1], points[i])
    if (Math.hypot(east, north) < 1) continue
    const angle = (Math.atan2(east, north) * 180 / Math.PI + 360) % 360
    const label = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'][Math.round(angle / 45) % 8]
    return { angle: Math.round(angle) % 360, label: `向${label}走` }
  }
  return null
}

function signedTurn(angle) {
  return ((angle + 180) % 360 + 360) % 360 - 180
}

function directionFromHeading(direction, heading) {
  if (!direction || !Number.isFinite(heading)) return direction
  const angle = signedTurn(direction.angle - heading)
  const turn = Math.abs(angle)
  let label = '直行'
  if (turn >= 157.5) label = '向后走'
  else if (turn >= 112.5) label = angle < 0 ? '左后方' : '右后方'
  else if (turn >= 67.5) label = angle < 0 ? '向左走' : '向右走'
  else if (turn >= 22.5) label = angle < 0 ? '左前方' : '右前方'
  return { angle, label }
}

function nextTurn(track, cursor) {
  const limit = Math.min(cursor + LOOK_AHEAD, track.total - 8)
  for (let i = 1; i < track.lengths.length - 1; i++) {
    const at = track.lengths[i]
    if (at < cursor) continue
    if (at + 4 > limit) break
    const point = track.points[i]
    const before = pointAt(track, Math.max(cursor, at - 6))
    const after = pointAt(track, Math.min(at + 5, limit))
    const incoming = directionOfHint([before, point])
    const outgoing = directionOfHint([point, after])
    if (!incoming || !outgoing) continue
    const delta = signedTurn(outgoing.angle - incoming.angle)
    if (Math.abs(delta) < 45) continue
    const meters = Math.ceil(at - cursor)
    const kind = Math.abs(delta) >= 155 ? 'back' : delta < 0 ? 'left' : 'right'
    return { meters, kind, label: ({ left: '左转', right: '右转', back: '掉头' })[kind] }
  }
  return null
}

function maneuverOf(turn, hint, heading) {
  const preview = previewOfHint(hint, heading)
  if (!preview) return null
  if (turn) {
    return { preview, meters: turn.meters, turnLabel: turn.label, instruction: `${turn.meters} 米后${turn.label}` }
  }
  return { preview, meters: preview.meters, turnLabel: '', instruction: `前行 ${preview.meters} 米` }
}

function previewOfHint(points = [], heading) {
  if (points.length < 2) return null
  const radians = (heading ?? 0) * Math.PI / 180
  const cosine = Math.cos(radians)
  const sine = Math.sin(radians)
  const projected = points.map(point => {
    const [east, north] = vector(points[0], point)
    return { x: east * cosine - north * sine, y: -east * sine - north * cosine }
  })
  const xs = projected.map(point => point.x)
  const ys = projected.map(point => point.y)
  const left = Math.min(...xs)
  const right = Math.max(...xs)
  const top = Math.min(...ys)
  const bottom = Math.max(...ys)
  const scale = 40 / Math.max(right - left, bottom - top, 1)
  const pixels = projected.map(point => ({
    x: 30 + (point.x - (left + right) / 2) * scale,
    y: 27 + (point.y - (top + bottom) / 2) * scale
  }))
  const segments = []
  let meters = 0
  for (let i = 1; i < pixels.length; i++) {
    const from = pixels[i - 1]
    const to = pixels[i]
    const length = Math.hypot(to.x - from.x, to.y - from.y)
    meters += distance(points[i - 1], points[i])
    if (!length) continue
    const angle = Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI
    segments.push({ id: i, ...from, length, angle, end: { ...to, angle } })
  }
  if (!segments.length) return null
  const arrowLeg = segments.find(segment => segment.id === hintArrowLeg(points))
  const tip = arrowLeg ? {
    x: arrowLeg.x + (arrowLeg.end.x - arrowLeg.x) * .8,
    y: arrowLeg.y + (arrowLeg.end.y - arrowLeg.y) * .8,
    angle: arrowLeg.angle
  } : segments[segments.length - 1].end
  return { start: pixels[0], segments, tip, meters: Math.max(1, Math.round(meters)) }
}

function hintArrowLeg(points) {
  for (let i = points.length - 1; i > 0; i--) {
    if (distance(points[i - 1], points[i]) >= 12) return i
  }
  return -1
}

function hintChevron(points) {
  const leg = hintArrowLeg(points)
  if (leg < 0) return []
  const from = points[leg - 1]
  const to = points[leg]
  const [east, north] = vector(from, to)
  const meters = Math.hypot(east, north)
  const tip = coordinateAt(from, to, .8)
  const side = Math.min(3.5, meters * .22)
  const longitudeScale = METERS_PER_DEGREE * Math.cos(tip.latitude * Math.PI / 180)
  const wing = sign => ({
    latitude: tip.latitude + (-north + sign * east) / meters * side / METERS_PER_DEGREE,
    longitude: tip.longitude + (-east - sign * north) / meters * side / longitudeScale
  })
  return [wing(-1), tip, wing(1)]
}

function initialProgress(track, origin) {
  return { track, trace: [origin], position: origin, cursor: 0, walked: 0, misses: 0, offRoute: false, arrived: false }
}

function updateProgress(current, point, { countDistance = true, newSegment = false } = {}) {
  if (current.arrived) return current
  const step = distance(current.position, point)
  if (step > 50) newSegment = true
  const next = { ...current, position: point }
  if (newSegment || distance(current.trace[current.trace.length - 1] || current.position, point) >= 4) {
    // Keep a gap across a GPS interruption or a large jump instead of drawing an unwalked shortcut.
    next.trace = [...current.trace, ...(newSegment ? [null] : []), point]
    if (!newSegment && countDistance) {
      const previous = current.trace[current.trace.length - 1]
      next.walked += previous ? distance(previous, point) : 0
    }
  }
  const fix = project(current.track, point, current.cursor, newSegment ? 0 : step)
  if (fix.gap > OFF_ROUTE) next.misses++
  else next.misses = 0
  next.offRoute = next.misses >= 2
  if (fix.gap <= OFF_ROUTE) next.cursor = Math.max(next.cursor, fix.meter)
  const endpoint = current.track.points[current.track.points.length - 1]
  next.arrived = !next.offRoute && current.track.total - next.cursor <= 14 && distance(point, endpoint) <= 14
  return next
}

function mapLines(progress, showHint, hint = showHint ? visibleHint(progress.track, progress.cursor) : []) {
  const lines = []
  let segment = []
  for (const point of [...progress.trace, null]) {
    if (point) segment.push(point)
    else {
      if (segment.length > 1) lines.push({ points: segment, color: '#151515', width: 6, borderColor: '#ffffff', borderWidth: 2 })
      segment = []
    }
  }
  if (hint.length > 1) {
    lines.push({ points: hint, color: '#333333', width: 5, dottedLine: true })
    const arrow = hintChevron(hint)
    if (arrow.length) lines.push({ points: arrow, color: '#151515', width: 3, borderColor: '#ffffff', borderWidth: 1 })
  }
  return lines
}

module.exports = { distance, trackOf, pointAt, initialProgress, updateProgress, mapLines, visibleHint, directionOfHint,
  directionFromHeading, nextTurn, maneuverOf, previewOfHint, signedTurn }

const assert = require('node:assert/strict')
const test = require('node:test')
const walk = require('../utils/blind-walk')
const provider = require('../cloudfunctions/api/blind-walk')

test('front hint is limited and cannot contain the final coordinate', () => {
  const points = [{ latitude: 30.65, longitude: 104.06 }, { latitude: 30.652, longitude: 104.06 }]
  const track = walk.trackOf(points)
  const hint = walk.visibleHint(track, track.total - 30)
  assert.equal(hint.length, 2)
  assert.ok(walk.distance(hint[1], points[1]) >= 7.99)
  assert.equal(walk.visibleHint(track, track.total - 4).length, 0)
  const startHint = walk.visibleHint(track, 0)
  assert.ok(walk.distance(startHint[0], startHint[1]) < 40.01)
})

test('guidance follows the immediate leg through a turn and stays inside the visible hint', () => {
  const start = { latitude: 30.65, longitude: 104.06 }
  const turn = { ...start, latitude: 30.65018 }
  const finish = { ...turn, longitude: 104.061 }
  const track = walk.trackOf([start, turn, finish])
  const hint = walk.visibleHint(track, 0)
  assert.deepEqual(walk.directionOfHint(hint), { angle: 0, label: '向北走' })
  const afterTurn = walk.visibleHint(track, track.lengths[1] + 1)
  assert.deepEqual(walk.directionOfHint(afterTurn), { angle: 90, label: '向东走' })
  const lines = walk.mapLines(walk.initialProgress(track, start), true)
  assert.equal(lines.length, 2)
  assert.equal(lines[0].dottedLine, true)
  assert.ok(lines.flatMap(line => line.points).every(point => walk.distance(point, start) < 40.1))
  assert.equal(walk.directionOfHint(walk.visibleHint(track, track.total - 4)), null)
})

test('route guidance uses the phone heading and wraps across north', () => {
  const east = { angle: 90, label: '向东走' }
  assert.deepEqual(walk.directionFromHeading(east, 90), { angle: 0, label: '直行' })
  assert.deepEqual(walk.directionFromHeading(east, 0), { angle: 90, label: '向右走' })
  assert.deepEqual(walk.directionFromHeading(east, 180), { angle: -90, label: '向左走' })
  assert.equal(walk.directionFromHeading(east, 270).label, '向后走')
  assert.deepEqual(walk.directionFromHeading({ angle: 2 }, 358), { angle: 4, label: '直行' })
  assert.equal(walk.directionFromHeading(east, null), east)
})

test('circular guidance and map use the same visible bend and distance as the phone rotates', () => {
  const start = { latitude: 30.65, longitude: 104.06 }
  const corner = { ...start, longitude: 104.0606 }
  const north = { ...corner, latitude: 30.651 }
  const track = walk.trackOf([start, corner, north])
  const cursor = track.lengths[1] - 23
  assert.equal(walk.nextTurn(track, 0), null)
  const turn = walk.nextTurn(track, cursor)
  assert.deepEqual(turn, { meters: 23, kind: 'left', label: '左转' })
  const hint = walk.visibleHint(track, cursor)
  const progress = { ...walk.initialProgress(track, start), cursor }
  assert.deepEqual(walk.mapLines(progress, true, hint).find(line => line.dottedLine).points, hint)
  const guide = walk.maneuverOf(turn, hint, 90)
  assert.equal(guide.meters, 23)
  assert.equal(guide.instruction, '23 米后左转')
  assert.ok(Math.abs(guide.preview.segments[0].angle + 90) < .01)
  assert.ok(Math.abs(Math.abs(guide.preview.tip.angle) - 180) < .01)
  for (const [heading, angle] of [[0, 0], [90, -90], [180, 180], [270, 90], [null, 0]]) {
    assert.equal(walk.maneuverOf(turn, hint, heading).instruction, '23 米后左转')
    const straight = walk.maneuverOf(null, walk.visibleHint(track, 0), heading)
    assert.equal(straight.instruction, '前行 40 米')
    assert.ok(Math.abs(walk.signedTurn(straight.preview.tip.angle - angle)) < .01)
  }
  const shortBend = [start, corner, { ...corner, latitude: corner.latitude + .00005 }]
  const shortBendLines = walk.mapLines(progress, true, shortBend)
  assert.ok(Math.abs(shortBendLines[1].points[1].latitude - start.latitude) < 1e-9)
  assert.ok(Math.abs(walk.maneuverOf(null, shortBend, 90).preview.tip.angle + 90) < .01)
  assert.ok(Math.abs(walk.maneuverOf(turn, hint, 0).preview.segments[0].angle) < .01)
  const southbound = walk.trackOf([start, corner, { ...corner, latitude: 30.649 }])
  assert.equal(walk.maneuverOf(walk.nextTurn(southbound, cursor), walk.visibleHint(southbound, cursor), 90).instruction, '23 米后右转')
  assert.equal(walk.maneuverOf(null, [], 90), null)
  const nearEnd = walk.trackOf([start, corner, { ...corner, latitude: corner.latitude + .00006 }])
  assert.equal(walk.nextTurn(nearEnd, cursor), null)
})

test('off-route state requires two fixes and preserves the walked trace', () => {
  const origin = { latitude: 30.65, longitude: 104.06 }
  const track = walk.trackOf([origin, { ...origin, latitude: 30.652 }])
  let progress = walk.initialProgress(track, origin)
  progress = walk.updateProgress(progress, walk.pointAt(track, 25))
  const deviation = { ...progress.position, longitude: 104.06026 }
  progress = walk.updateProgress(progress, deviation)
  assert.equal(progress.offRoute, false)
  progress = walk.updateProgress(progress, deviation)
  assert.equal(progress.offRoute, true)
  assert.equal(progress.arrived, false)
  assert.ok(progress.walked > 25)
  assert.ok(walk.mapLines(progress, false).every(line => !line.dottedLine))
  const afterGap = walk.updateProgress(progress, { ...origin, latitude: 30.6513 }, { newSegment: true })
  assert.equal(afterGap.walked, progress.walked)
  assert.ok(afterGap.trace.includes(null))
})

test('Tencent planner compares real leg distances and prefers a suitable park', async () => {
  const from = { latitude: 30.65, longitude: 104.06 }
  const calls = []
  const plan = await provider.plan({ from, targetMeters: 2000, roundTrip: true, preference: 'parks' }, async (path, input) => {
    calls.push({ path, input })
    if (path.includes('search')) {
      const park = input.keyword === '公园'
      return { data: [{ id: park ? 'park' : 'plaza', title: input.keyword, location: { lat: park ? 30.657 : 30.658, lng: 104.06 } }] }
    }
    const [lat, lng] = input.from.split(',').map(Number)
    const [endLat, endLng] = input.to.split(',').map(Number)
    const park = lat === 30.657 || endLat === 30.657
    return { result: { routes: [{ distance: park ? 1050 : 1000,
      polyline: [lat, lng, Math.round((endLat - lat) * 1e6), Math.round((endLng - lng) * 1e6)] }] } }
  })
  assert.equal(plan.destination.name, '公园')
  assert.equal(plan.meters, 2100)
  assert.deepEqual(plan.back.points.at(-1), from)
  assert.equal(calls.filter(call => call.path.includes('direction')).length, 4)
})

test('route provider signals no route and does not construct a straight-line fallback', async () => {
  const from = { latitude: 30.65, longitude: 104.06 }
  await assert.rejects(provider.plan({ from, targetMeters: 1000 }, async () => ({ data: [] })), { code: 'WALK_NO_ROUTE' })
})

function mockPage(t) {
  let options
  const oldPage = global.Page
  const oldWx = global.wx
  global.Page = value => { options = value }
  global.wx = { getDeviceInfo: () => ({ platform: 'devtools' }) }
  const path = require.resolve('../pages/blind-walk/index')
  delete require.cache[path]
  require(path)
  const page = { ...options, data: { ...options.data }, setData(update) { Object.assign(this.data, update) } }
  t.after(() => { page.onUnload(); global.Page = oldPage; global.wx = oldWx; delete require.cache[path] })
  page.onLoad()
  page.onShow()
  page.selectDistance({ currentTarget: { dataset: { value: .5 } } })
  return page
}

test('single leg finishes on arrival and only reveals on tap', async t => {
  const page = mockPage(t)
  await page.startSimulation()
  for (let i = 0; i < 25 && page.data.stage === 'walking'; i++) page.simulateStep()
  assert.equal(page.data.stage, 'done')
  assert.equal(page.data.readyToReveal, true)
  assert.equal(page.data.destinationName, '')
  page.reveal()
  assert.match(page.data.destinationName, /林间公园/)
})

test('authorized setup shows the local map fix, while an unauthorized setup waits for a tap', async t => {
  const page = mockPage(t)
  page.setData({ canSimulate: false, previewState: 'idle', previewMarkers: [] })
  const fix = { latitude: 31.2, longitude: 121.5, accuracy: 8 }
  let authorized = false
  let requests = 0
  global.wx.getSetting = ({ success }) => success({ authSetting: { 'scope.userLocation': authorized } })
  global.wx.getLocation = ({ success }) => { requests++; success(fix) }
  page.refreshPreviewOnOpen()
  assert.equal(requests, 0)
  authorized = true
  page.refreshPreviewOnOpen()
  await page.previewTask
  assert.equal(requests, 1)
  assert.equal(page.data.previewState, 'live')
  assert.deepEqual(page.data.previewCenter, { latitude: 31.2, longitude: 121.5 })
  assert.equal(page.data.previewMarkers[0].longitude, 121.5)
  assert.equal(page.data.preview3d, true)
  page.togglePreview3d()
  assert.equal(page.data.preview3d, false)
  page.togglePreview3d()
  assert.equal(page.data.preview3d, true)
  assert.deepEqual(page.data.previewCenter, { latitude: 31.2, longitude: 121.5 })
  assert.equal(requests, 1)
})

test('switching themes saves the choice and keeps the current walk and map view', async t => {
  const page = mockPage(t)
  const storage = new Map()
  global.wx.getStorageSync = key => storage.get(key)
  global.wx.setStorageSync = (key, value) => storage.set(key, value)
  await page.startSimulation()
  page.simulateStep()
  const progress = page.progress
  const { lines, latitude, longitude, distanceValue } = page.data
  page.toggleTheme()
  assert.equal(page.data.darkTheme, false)
  assert.equal(storage.get('blindWalkTheme'), 'light')
  assert.equal(page.progress, progress)
  assert.deepEqual([page.data.lines, page.data.latitude, page.data.longitude, page.data.distanceValue],
    [lines, latitude, longitude, distanceValue])
  page.toggleTheme()
  assert.equal(page.data.darkTheme, true)
  assert.equal(storage.get('blindWalkTheme'), 'dark')
})

test('compass updates camera and HUD without changing route and stops when the page hides', async t => {
  const page = mockPage(t)
  let listener
  let stops = 0
  global.wx.onCompassChange = callback => { listener = callback }
  global.wx.offCompassChange = callback => { assert.equal(callback, listener) }
  global.wx.startCompass = () => {}
  global.wx.stopCompass = () => { stops++ }
  await page.startSimulation()
  page.onWalkMapReady()
  page.startHeadingTracking()
  const { markers, lines } = page.data
  listener({ direction: 90 })
  assert.equal(page.data.mapRotation, 270)
  assert.deepEqual(page.data.direction, { angle: 0, label: '直行' })
  assert.deepEqual(page.data.lines, lines)
  assert.deepEqual(page.data.markers, markers)
  listener({ direction: 180, accuracy: 'unreliable' })
  assert.equal(page.data.mapRotation, 270)
  page.markHeadingStale()
  assert.equal(page.data.headingStale, true)
  assert.equal(page.data.mapRotation, 270)
  listener({ direction: 91 })
  assert.equal(page.data.headingStale, false)
  assert.equal(page.data.mapRotation, 269)
  page.onHide()
  assert.equal(stops, 1)
  listener({ direction: 270 })
  assert.equal(page.data.mapRotation, 269)
})

test('initial simulated heading applies after native map is ready, then turns in screen-relative directions', async t => {
  const page = mockPage(t)
  await page.startSimulation()
  assert.equal(page.data.mapScale, 19)
  assert.equal(page.data.mapRotation, 0)
  page.onWalkMapReady()
  assert.equal(page.data.mapRotation, 270)
  assert.deepEqual(page.data.direction, { angle: 0, label: '直行' })
  const phoneMarker = page.data.markers[0]
  assert.equal(phoneMarker.rotate, 90)
  assert.equal(phoneMarker.flat, true)
  for (const [rotation, label, angle] of [[180, '向左走', 180], [90, '向后走', 90], [0, '向右走', 0]]) {
    page.simulateTurn()
    assert.equal(page.data.mapRotation, rotation)
    assert.equal(page.data.direction.label, label)
    assert.equal((page.data.markers[0].rotate + rotation) % 360, 0)
    assert.equal(page.data.maneuver.instruction, '前行 40 米')
    assert.ok(Math.abs(walk.signedTurn(page.data.maneuver.preview.tip.angle - angle)) < .01)
  }
})

test('simulator walks, reroutes, reveals on tap and ends after return', async t => {
  const page = mockPage(t)
  page.toggleReturn({ detail: { value: true } })
  await page.startSimulation()
  assert.equal(page.data.stage, 'walking')
  assert.equal(page.data.destinationName, '')
  assert.equal(JSON.stringify(page.data).includes('林间公园'), false)
  page.simulateStep()
  page.simulateDeviation()
  assert.equal(page.data.offRoute, true)
  const walked = page.progress.walked
  await page.replan()
  assert.equal(page.data.offRoute, false)
  assert.equal(page.progress.walked, walked)
  for (let i = 0; i < 20 && page.data.stage === 'walking'; i++) page.simulateStep()
  assert.equal(page.data.stage, 'arrived')
  assert.equal(page.data.destinationName, '')
  page.reveal()
  assert.match(page.data.destinationName, /林间公园/)
  page.continueReturn()
  assert.equal(page.data.returning, true)
  for (let i = 0; i < 20 && page.data.stage === 'walking'; i++) page.simulateStep()
  assert.equal(page.data.stage, 'done')
  assert.equal(page.data.status, '已回到出发点')
})

const config = require('../../config/cloud')
const { distance, trackOf, pointAt, initialProgress, updateProgress, mapLines, visibleHint, directionOfHint,
  directionFromHeading, nextTurn, maneuverOf, signedTurn } = require('../../utils/blind-walk')

const DEFAULT_CENTER = { latitude: 30.651, longitude: 104.065 }
const PAUSED = '散步已暂停'
const THEME_KEY = 'blindWalkTheme'
const WALK_MAP_SCALE = 19

function location() {
  return new Promise((resolve, reject) => wx.getLocation({
    type: 'gcj02', isHighAccuracy: true, highAccuracyExpireTime: 3500, success: resolve, fail: reject
  }))
}

function coordinate(point) {
  return { latitude: point.latitude, longitude: point.longitude }
}

function simulateRoute({ from, origin, targetMeters, roundTrip, returning, preference }) {
  const legMeters = targetMeters / (roundTrip ? 2 : 1)
  const firstSegment = Math.min(58, legMeters / 2)
  const north = (legMeters - firstSegment) / 111195
  const east = firstSegment / (111195 * Math.cos(from.latitude * Math.PI / 180))
  const turn = { latitude: from.latitude, longitude: from.longitude + east }
  const end = { latitude: from.latitude + north, longitude: turn.longitude }
  const outbound = { points: [from, turn, end] }
  const back = { points: [end, { latitude: end.latitude, longitude: origin.longitude }, origin] }
  if (returning) return { back: { points: [from, { latitude: from.latitude, longitude: origin.longitude }, origin] } }
  return { outbound, back: roundTrip ? back : null, destination: { name: preference === 'parks' ? '示例 · 林间公园' : '示例 · 城市广场' }, meters: targetMeters }
}

async function requestRoute(input, simulated) {
  if (simulated) return simulateRoute(input)
  if (!config.envId || !wx.cloud) throw new Error('步行路线服务尚未配置，请稍后重试')
  let response
  try {
    response = await wx.cloud.callFunction({ name: 'api', data: { action: 'walk.plan', input } })
  } catch (_) {
    throw new Error('连接路线服务失败，请检查网络后重试')
  }
  if (!response.result?.ok) throw new Error(response.result?.message || '暂时无法规划路线')
  return response.result.data
}

Page({
  data: {
    stage: 'setup', distances: [.5, 1, 2, 3, 5], kilometers: 2, preference: 'parks', roundTrip: false,
    canSimulate: false, simulated: false, busy: false, paused: false, offRoute: false,
    returning: false, readyToReveal: false, destinationName: '', error: '', status: '',
    darkTheme: true, distanceValue: '0', distanceUnit: '米', direction: null,
    mapScale: WALK_MAP_SCALE, mapRotation: 0, headingAvailable: false, headingStale: false, maneuver: null,
    navTop: 20, navHeight: 44,
    previewState: 'idle', previewCenter: DEFAULT_CENTER, previewMarkers: [], preview3d: true,
    markers: [], lines: [], ...DEFAULT_CENTER
  },
  onLoad() {
    const statusBar = wx.getWindowInfo?.()?.statusBarHeight || 20
    const capsule = wx.getMenuButtonBoundingClientRect?.()
    const navTop = capsule?.height > 0 && capsule.top >= statusBar ? capsule.top : statusBar
    const navHeight = Math.max(44, capsule?.height || 0)
    this.setData({ navTop, navHeight, canSimulate: wx.getDeviceInfo?.().platform === 'devtools' })
    this.applyTheme(wx.getStorageSync?.(THEME_KEY) !== 'light')
    this.follow = true
    this.trackerVersion = 0
    this.receiveFix = fix => {
      if (!this.tracking || !this.visible || this.data.paused) return
      if (this.data.busy) { this.renderProgress(fix); return }
      this.acceptFix(fix)
    }
  },
  onShow() {
    this.visible = true
    if (this.data.stage === 'setup') this.refreshPreviewOnOpen()
    if (this.resumeOnShow && this.data.stage === 'walking' && !this.data.paused) this.startTracking()
    this.resumeOnShow = false
  },
  applyTheme(darkTheme) {
    this.setData({ darkTheme })
    wx.setNavigationBarColor?.({
      frontColor: darkTheme ? '#ffffff' : '#000000',
      backgroundColor: darkTheme ? '#141414' : '#f5f5f5'
    })
    wx.setBackgroundColor?.({ backgroundColor: darkTheme ? '#141414' : '#f5f5f5' })
  },
  toggleTheme() {
    const darkTheme = !this.data.darkTheme
    this.applyTheme(darkTheme)
    wx.setStorageSync?.(THEME_KEY, darkTheme ? 'dark' : 'light')
  },
  goBack() { wx.navigateBack() },
  togglePreview3d() { this.setData({ preview3d: !this.data.preview3d }) },
  onHide() {
    this.visible = false
    this.resumeOnShow = this.data.stage === 'walking' && !this.data.paused
    this.stopTracking()
  },
  onUnload() {
    this.visible = false
    this.disposed = true
    this.stopTracking()
  },
  selectDistance(event) { this.setData({ kilometers: Number(event.currentTarget.dataset.value) }) },
  selectPreference(event) { this.setData({ preference: event.currentTarget.dataset.value }) },
  toggleReturn(event) { this.setData({ roundTrip: event.detail.value }) },
  refreshPreviewOnOpen() {
    if (this.data.canSimulate) {
      if (this.data.previewState === 'idle') this.setData({ previewState: 'demo', previewMarkers: [this.previewMarker(DEFAULT_CENTER)] })
      return
    }
    if (this.data.previewState === 'live' && Date.now() - this.previewFix?.time < 30000) return
    wx.getSetting?.({
      success: ({ authSetting }) => {
        if (this.visible && this.data.stage === 'setup' && authSetting?.['scope.userLocation']) this.loadPreviewLocation()
      }
    })
  },
  previewMarker(point) {
    return { ...coordinate(point), id: 1, iconPath: '/static/map/selected.png', width: 23, height: 28 }
  },
  onPreviewMapReady() {
    if (this.previewMapReady || this.data.stage !== 'setup') return
    this.previewMapReady = true
    wx.createMapContext?.('blind-walk-preview', this)?.setCenterOffset?.({ offset: [.5, .29], fail: () => {} })
  },
  locatePreview() {
    if (this.previewTask || this.data.busy) return
    this.loadPreviewLocation().then(fix => {
      if (fix || !this.visible || this.data.stage !== 'setup') return
      wx.getSetting?.({
        success: ({ authSetting }) => {
          if (this.visible && authSetting?.['scope.userLocation'] === false) {
            this.setData({ previewState: 'denied' })
          }
        }
      })
    })
  },
  openPreviewSettings() {
    wx.openSetting?.({
      success: ({ authSetting }) => {
        if (this.visible && authSetting?.['scope.userLocation']) this.loadPreviewLocation()
      }
    })
  },
  loadPreviewLocation() {
    if (this.previewTask) return this.previewTask
    this.setData({ previewState: 'loading' })
    this.previewTask = location().then(fix => {
      if (!Number.isFinite(fix?.latitude) || !Number.isFinite(fix?.longitude)) throw new Error('定位不可用')
      if (this.visible && this.data.stage === 'setup') {
        this.setData({ previewState: 'live', previewCenter: coordinate(fix), previewMarkers: [this.previewMarker(fix)] })
      }
      this.previewFix = { fix, time: Date.now() }
      return fix
    }).catch(() => {
      if (this.visible && this.data.stage === 'setup') this.setData({ previewState: 'unavailable' })
      return null
    }).finally(() => { this.previewTask = null })
    return this.previewTask
  },
  startReal() { return this.start(false) },
  startSimulation() { if (this.data.canSimulate) return this.start(true) },
  async start(simulated) {
    if (this.data.busy || this.data.stage !== 'setup') return
    this.setData({ busy: true, error: '' })
    try {
      if (!simulated && (!config.envId || !wx.cloud)) throw new Error('步行路线服务尚未配置，请稍后重试')
      let fix
      try {
        if (simulated) fix = { ...DEFAULT_CENTER, accuracy: 5 }
        else {
          fix = await this.previewTask
          if (!fix && Date.now() - (this.previewFix?.time ?? 0) < 10000) fix = this.previewFix.fix
          if (!this.goodFix(fix)) fix = await location()
        }
      }
      catch (_) { throw new Error('无法获取当前位置，请检查微信的定位权限后重试') }
      if (!this.goodFix(fix)) throw new Error('当前定位精度不足，请到开阔处重试')
      this.origin = coordinate(fix)
      const route = await requestRoute(this.routeInput(this.origin), simulated)
      if (this.disposed) return
      this.progress = initialProgress(trackOf(route.outbound.points), this.origin)
      this.route = route
      this.latestFix = fix
      this.mapReady = false
      this.setData({ stage: 'walking', simulated, mapScale: WALK_MAP_SCALE,
        status: simulated ? '模拟散步' : '沿短虚线轻松走', busy: false })
      if (simulated) {
        const initialDirection = directionOfHint(visibleHint(this.progress.track, 0))
        this.setHeading(initialDirection?.angle ?? 0)
      }
      this.renderProgress(fix)
      if (this.visible) this.startTracking()
      else this.resumeOnShow = true
    } catch (error) {
      if (!this.disposed) this.setData({ busy: false, error: error.message || '暂时无法规划路线' })
    }
  },
  routeInput(from, returning = false) {
    return {
      from, origin: this.origin, returning, roundTrip: this.data.roundTrip,
      preference: this.data.preference,
      targetMeters: Math.max(100, this.data.kilometers * 1000 - (this.progress?.walked || 0))
    }
  },
  goodFix(fix) {
    return Number.isFinite(fix?.latitude) && Number.isFinite(fix?.longitude)
      && Number.isFinite(fix?.accuracy) && fix.accuracy >= 0 && fix.accuracy <= 25
  },
  startTracking() {
    if (this.data.simulated || !this.visible || this.tracking) return
    const version = ++this.trackerVersion
    this.tracking = true
    this.startHeadingTracking()
    this.latestFix = null
    this.skipNextDistance = true
    wx.onLocationChange(this.receiveFix)
    this.setData({ status: '正在等待定位' })
    this.armFixTimeout()
    wx.startLocationUpdate({
      type: 'gcj02',
      fail: () => {
        if (version !== this.trackerVersion || !this.visible) return
        this.stopTracking()
        this.setData({ paused: true, status: PAUSED, error: '定位更新未开启，请检查微信定位权限后继续' })
        this.renderProgress(null)
      }
    })
  },
  stopTracking() {
    this.trackerVersion++
    clearTimeout(this.fixTimer)
    this.latestFix = null
    this.skipNextDistance = true
    this.stopHeadingTracking()
    if (!this.tracking) return
    this.tracking = false
    wx.offLocationChange(this.receiveFix)
    wx.stopLocationUpdate()
  },
  startHeadingTracking() {
    this.markHeadingStale()
    if (!wx.startCompass || !wx.onCompassChange || !wx.offCompassChange || !wx.stopCompass) return
    const listener = ({ direction, accuracy }) => {
      if (this.headingListener !== listener || !this.visible || this.data.paused || !Number.isFinite(direction)
        || accuracy === 'unreliable' || (typeof accuracy === 'number' && accuracy < 0)) return
      clearTimeout(this.headingTimeout)
      this.headingTimeout = setTimeout(() => this.markHeadingStale(), 3000)
      const heading = ((direction % 360) + 360) % 360
      if (this.data.headingStale || !Number.isFinite(this.phoneHeading) || Math.abs(signedTurn(heading - this.phoneHeading)) >= 3) {
        this.setHeading(heading)
      }
    }
    this.headingListener = listener
    wx.onCompassChange(listener)
    wx.startCompass({
      fail: () => {
        if (this.headingListener !== listener) return
        this.stopHeadingTracking()
        this.markHeadingStale()
      }
    })
  },
  stopHeadingTracking() {
    clearTimeout(this.headingTimeout)
    if (!this.headingListener) return
    const listener = this.headingListener
    this.headingListener = null
    wx.offCompassChange(listener)
    wx.stopCompass()
  },
  markHeadingStale() {
    if (Number.isFinite(this.phoneHeading) && !this.data.headingStale) this.setData({ headingStale: true })
  },
  setHeading(heading) {
    this.phoneHeading = heading
    if (!this.mapReady) return
    this.setData({
      // The map turns its ground clockwise; the phone heading turns the ground the other way.
      mapRotation: (360 - (heading ?? 0)) % 360,
      headingAvailable: Number.isFinite(heading),
      headingStale: false,
      markers: this.walkMarkers(this.progress.position),
      ...this.guidance(heading)
    })
  },
  walkMarkers(point) {
    if (this.mapReady && Number.isFinite(this.phoneHeading)) {
      return [{ ...point, id: 1, iconPath: '/static/map/walk-heading.png', width: 40, height: 40,
        anchor: { x: .5, y: .5 }, rotate: this.phoneHeading, flat: true }]
    }
    return [this.previewMarker(point)]
  },
  guidance(heading) {
    const direction = directionFromHeading(this.routeDirection, heading) || null
    return { direction, maneuver: maneuverOf(this.routeTurn, this.routeHint, heading) }
  },
  onWalkMapReady() {
    if (this.mapReady || this.data.stage === 'setup') return
    this.mapReady = true
    this.setHeading(this.phoneHeading ?? null)
  },
  armFixTimeout() {
    clearTimeout(this.fixTimer)
    this.fixTimer = setTimeout(() => {
      this.latestFix = null
      this.skipNextDistance = true
      this.setData({ status: '定位信号较弱，正在等待更新' })
      this.renderProgress(null)
    }, 12000)
  },
  acceptFix(fix) {
    if (this.data.stage !== 'walking' || this.data.paused) return
    if (!this.goodFix(fix)) {
      this.latestFix = null
      this.skipNextDistance = true
      this.setData({ status: '定位不够准确，正在等待更新' })
      this.renderProgress(null)
      return
    }
    if (!this.data.simulated) this.armFixTimeout()
    this.latestFix = fix
    this.progress = updateProgress(this.progress, coordinate(fix), { newSegment: !!this.skipNextDistance })
    this.skipNextDistance = false
    if (this.progress.arrived) return this.arrive(fix)
    this.setData({ offRoute: this.progress.offRoute,
      status: this.progress.offRoute ? '你已偏离路线' : this.data.returning ? '正在返回出发点' : '沿短虚线轻松走' })
    this.renderProgress(fix)
  },
  renderProgress(fix) {
    const point = this.progress.position
    const meters = Math.round(this.progress.walked)
    const showHint = !!fix && !this.progress.offRoute && !this.data.paused && this.data.stage === 'walking'
    this.routeHint = showHint ? visibleHint(this.progress.track, this.progress.cursor) : []
    this.routeDirection = directionOfHint(this.routeHint)
    this.routeTurn = this.routeDirection ? nextTurn(this.progress.track, this.progress.cursor) : null
    this.setData({
      ...(this.follow && fix ? point : {}),
      ...this.guidance(this.mapReady ? this.phoneHeading : null),
      markers: this.walkMarkers(point),
      distanceValue: meters < 1000 ? String(meters) : (meters / 1000).toFixed(2),
      distanceUnit: meters < 1000 ? '米' : '公里',
      lines: mapLines(this.progress, showHint, this.routeHint)
    })
  },
  regionChange(event) {
    if (event.type === 'begin' && ['gesture', 'drag', 'scale'].includes(event.causedBy || event.detail?.causedBy)) this.follow = false
  },
  recenter() {
    if (!this.progress) return
    this.follow = true
    this.setData(this.progress.position)
  },
  async replan() {
    if (this.data.busy || this.data.paused || !this.data.offRoute || this.data.stage !== 'walking') return
    if (!this.latestFix) return this.setData({ error: '请等待定位恢复后再重新规划' })
    const from = coordinate(this.latestFix)
    this.setData({ busy: true, error: '' })
    try {
      const route = await requestRoute(this.routeInput(from, this.data.returning), this.data.simulated)
      if (this.disposed) return
      const { returning } = this.data
      if (!returning) this.route = route
      this.progress = { ...this.progress, track: trackOf((returning ? route.back : route.outbound).points),
        cursor: 0, misses: 0, offRoute: false, arrived: false }
      this.setData({ busy: false, offRoute: false, status: returning ? '已更新回程指引' : '已更新步行指引' })
      this.renderProgress(this.latestFix)
    } catch (error) {
      if (!this.disposed) this.setData({ busy: false, error: error.message || '重新规划失败，请重试' })
    }
  },
  arrive(fix) {
    if (this.data.returning) return this.finish('已回到出发点')
    this.setData({ readyToReveal: true, offRoute: false })
    if (!this.data.roundTrip) return this.finish('你已到达')
    this.stopTracking()
    this.setData({ stage: 'arrived', status: '你已到达', paused: false })
    this.renderProgress(fix)
  },
  reveal() {
    if (this.data.readyToReveal) this.setData({ destinationName: this.route.destination.name })
  },
  continueReturn() {
    if (this.data.stage !== 'arrived' || !this.route.back) return
    this.progress = { ...this.progress, track: trackOf(this.route.back.points),
      cursor: 0, misses: 0, offRoute: false, arrived: false }
    this.setData({ stage: 'walking', returning: true, status: '正在返回出发点' })
    this.renderProgress(this.progress.position)
    this.startTracking()
  },
  togglePause() {
    if (this.data.paused) {
      this.setData({ paused: false, status: this.data.returning ? '正在返回出发点' : '继续散步', error: '' })
      this.startTracking()
      return
    }
    this.stopTracking()
    this.setData({ paused: true, status: PAUSED })
    this.renderProgress(null)
  },
  endEarly() {
    wx.showModal({
      title: '结束这次散步？', content: '结束后会显示已走距离。', confirmText: '结束',
      success: result => { if (result.confirm && !this.disposed) this.finish('散步已结束') }
    })
  },
  finish(status) {
    this.stopTracking()
    this.setData({ stage: 'done', status, paused: false, error: '', offRoute: false, busy: false })
    this.renderProgress(null)
  },
  restart() {
    this.mapReady = false
    this.progress = null
    this.route = null
    this.routeDirection = null
    this.routeHint = []
    this.routeTurn = null
    this.setHeading(null)
    this.previewMapReady = false
    this.follow = true
    this.setData({ stage: 'setup', returning: false, readyToReveal: false, destinationName: '', status: '',
      error: '', distanceValue: '0', distanceUnit: '米', direction: null, maneuver: null,
      mapRotation: 0, headingAvailable: false, headingStale: false, lines: [], markers: [] })
    this.refreshPreviewOnOpen()
  },
  simulateStep() {
    const { track, cursor } = this.progress
    this.acceptFix({ ...pointAt(track, Math.min(cursor + 35, track.total)), accuracy: 5 })
  },
  simulateTurn() {
    if (!this.data.simulated || this.data.stage !== 'walking' || this.data.paused || this.data.busy) return
    this.setHeading(((this.phoneHeading ?? 0) + 90) % 360)
  },
  simulateDeviation() {
    const fix = { ...this.progress.position, latitude: this.progress.position.latitude + .00032, accuracy: 5 }
    this.acceptFix(fix)
    this.acceptFix(fix)
  }
})

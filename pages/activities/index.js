const { STREET_SCALE, MAP_TILT_SETTINGS, recenterAvatar, changeMapTilt, syncMapTilt, toggleMapTilt } = require('../../utils/map-view')
const ownAvatar = require('../../utils/own-map-avatar')
const api = require('../../utils/api')
const { syncTabBar } = require('../../utils/navigation')
const panelMethods = require('../../utils/map-panel')
const { LAYOUT } = require('../../utils/panel')
Page({
  data: { failedCovers: {}, coverRatios: {}, demoMode: api.config.demoMode, items: [], cursor: null, loading: false, error: '', query: '', latitude: 30.657, longitude: 104.066, mapScale: STREET_SCALE, mapSkew: 0, mapSettings: MAP_TILT_SETTINGS, mapTiltOpen: false, markers: [], layout: LAYOUT, panelHeight: 400, panelBottom: 48, bottomBarHeight: 48, safeBottom: 0, keyboardHeight: 0, searchFocused: false, collapsed: false, dragging: false, panelExpanded: false, viewMode: 'browse', selectedId: '', interactionBusy: false },
  ...panelMethods,
  changeMapTilt,
  acceptMapAvatarArt: ownAvatar.acceptMapAvatarArt,
  refreshMapAvatar() { ownAvatar.render(this) },
  toggleMapTilt,
  regionChanged: syncMapTilt,
  onLoad() {
    this.panelTab = 'service'
    this.avatarFallback = getApp().globalData.center || { latitude: this.data.latitude, longitude: this.data.longitude }
    this.setData({ ...this.avatarFallback, deviceMapMarker: null })
    this.measure()
  },
  onReady() {
    this.map = wx.createMapContext('activity-map', this)
    this.syncOwnAvatar()
  },
  onResize() { this.measure() },
  onHide() { clearInterval(this.ownIdleTimer); this.locationRequest = null; this.recenterVersion = (this.recenterVersion || 0) + 1; this.drag = null; this.finishSearch() },
  onShow() {
    syncTabBar(this, 'service')
    if (this.map) this.syncOwnAvatar()
    clearInterval(this.ownIdleTimer)
    this.ownIdleTimer = setInterval(() => ownAvatar.advanceIdle(this), 320)
    this.load()
  },
  onUnload() { clearInterval(this.ownIdleTimer); this.disposed = true; this.version = (this.version || 0) + 1 },
  syncOwnAvatar() {
    ownAvatar.render(this)
    ownAvatar.load(this)
    this.locateDevice(!this.devicePosition)
  },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()) }, onReachBottom() { if (this.data.cursor) this.loadMore() },
  input(event) { this.setData({ query: event.detail.value }) }, search() { this.finishSearch(); wx.hideKeyboard({}); this.load() },
  locate() { this.locateDevice(true, true) },
  locateDevice(center, showError = false) {
    ownAvatar.locateDevice(this, 'mapScale', { current: () => true, center, showError })
  },
  searchFocus() { this.relayout(1, { searchFocused: true }) },
  keyboardChanged(event) { const height = Math.max(0, event.detail.height || 0); if (height && this.data.searchFocused) this.relayout(1, { keyboardHeight: height }); else if (!height && this.data.keyboardHeight) this.finishSearch() },
  finishSearch() { if (this.data.keyboardHeight || this.data.searchFocused) this.relayout(1, { keyboardHeight: 0, searchFocused: false }) },
  loadMore() { this.load(true) },
  decorate(item) {
    const row = api.decorate(item)
    const start = new Date(item.startAt)
    const end = new Date(item.endAt)
    const pad = value => String(value).padStart(2, '0')
    const day = value => `${pad(value.getMonth() + 1)}/${pad(value.getDate())}`
    const time = value => `${pad(value.getHours())}:${pad(value.getMinutes())}`
    return {
      ...row,
      shortTime: `${day(start)} ${time(start)}–${day(start) === day(end) ? '' : day(end) + ' '}${time(end)}`,
      dayText: String(start.getDate()).padStart(2, '0'),
      monthText: `${start.getMonth() + 1}月`,
      fillPercent: Math.min(100, Math.round(((item.joinedCount || 0) / (item.capacity || 1)) * 100)),
      stateText: item.cancelled ? '已取消' : item.joined ? '已报名' : item.activityClosed ? '已满或已开始' : '可报名'
    }
  },
  coverFailed(event) { this.setData({ failedCovers: { ...this.data.failedCovers, [event.currentTarget.dataset.id]: true } }) },
  coverLoaded(event) {
    const { width, height } = event.detail || {}
    if (!(width > 0) || !(height > 0)) return
    const ratio = Math.min(1.5, Math.max(0.6, height / width))
    this.setData({ [`coverRatios.${event.currentTarget.dataset.id}`]: Math.round(100 / ratio) })
  },
  async load(more = false) {
    if (more === true && (this.data.loading || !this.data.cursor)) return
    const version = this.version = (this.version || 0) + 1
    this.setData({ loading: true, error: '' })
    try {
      const result = await api.request('feed', { kind: 'activity', query: this.data.query, center: getApp().globalData.center, cursor: more === true ? this.data.cursor : undefined })
      if (!this.disposed && version === this.version) {
        const items = more === true ? this.data.items.concat(result.items.map(item => this.decorate(item))) : result.items.map(item => this.decorate(item))
        this.markerItems = items.filter(item => Number.isFinite(item.latitude) && Number.isFinite(item.longitude))
        this.setData({
          items,
          cursor: result.cursor,
          markers: this.markerItems.map((item, index) => ({ id: index + 1, latitude: item.latitude, longitude: item.longitude, iconPath: '/static/map/point.png', width: 24, height: 30, callout: { content: item.title, display: 'BYCLICK', padding: 8, borderRadius: 8 } }))
        })
      }
    } catch (error) { if (!this.disposed && version === this.version) this.setData({ error: error.message }) }
    finally { if (!this.disposed && version === this.version) this.setData({ loading: false }) }
  },
  focusCard(event) {
    if (Date.now() < (this.ignoreTapUntil || 0)) return
    const item = this.data.items.find(row => row.id === event.currentTarget.dataset.id)
    if (!item) return
    this.setData({ selectedId: item.id, markers: this.data.markers.map(marker => ({ ...marker, iconPath: this.markerItems?.[marker.id - 1]?.id === item.id ? '/static/map/selected.png' : '/static/map/point.png', callout: { ...marker.callout, display: this.markerItems?.[marker.id - 1]?.id === item.id ? 'ALWAYS' : 'BYCLICK' } })) })
    if (Number.isFinite(item.latitude) && Number.isFinite(item.longitude)) recenterAvatar(this, 'mapScale', () => item)
  },
  open(event) { this.focusCard(event); wx.navigateTo({ url: `/pages/detail/index?id=${encodeURIComponent(event.currentTarget.dataset.id)}` }) },
  async cardAction(event) {
    if (this.data.interactionBusy) return
    const { id, action } = event.currentTarget.dataset
    const item = this.data.items.find(row => row.id === id)
    if (!item || !['like.set', 'favorite.set'].includes(action)) return
    this.setData({ interactionBusy: true })
    try {
      await api.ensureProfile()
      await api.request(action, { id, active: action === 'like.set' ? !item.liked : !item.saved })
      const updated = this.decorate(await api.request('content.get', { id }))
      if (!this.disposed) this.setData({ items: this.data.items.map(row => row.id === id ? updated : row) })
    } catch (error) { api.toast(error) }
    finally { if (!this.disposed) this.setData({ interactionBusy: false }) }
  },
  markerTap(event) {
    const item = this.markerItems?.[Number(event.detail.markerId) - 1]
    if (item) this.open({ currentTarget: { dataset: { id: item.id } } })
  },
  publish() { wx.navigateTo({ url: '/pages/publish/index?kind=activity' }) }
})

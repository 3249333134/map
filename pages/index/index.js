const { STREET_SCALE, MAP_TILT_SETTINGS, applyAvatarView, recenterAvatar, changeMapTilt, syncMapTilt, toggleMapTilt } = require('../../utils/map-view')
const ownAvatar = require('../../utils/own-map-avatar')
const panelMethods = require('../../utils/map-panel')
const { stops, clamp, snap, isCollapsed, LAYOUT } = require('../../utils/panel')
const { markersFor, cosplayerMarkersFor, AVATAR_POSE } = require('../../utils/markers')
const avatarCache = require('../../utils/avatar-cache')
const { blurLocation } = require('../../utils/location-blur')
const { travelDuration } = require('../../utils/movement-speed')
const { WALK_FRAMES, WALK_SETTLE_FRAME } = require('../../utils/map-voxel-sprite')
const shout = require('../../utils/map-shout')
const { resetCombo, tapCombo, projectCombo } = require('../../utils/shout-combo')

const api = require('../../utils/api')
const route = require('../../utils/route')
const { navigate, syncTabBar, openProfileSettings } = require('../../utils/navigation')
const EXAMPLES = api.config.demoMode ? require('../../data/demo') : []
const ENCOUNTER_DURATION = 1500
// 足迹轨迹取景的顶部留白：不再整块预留胶囊高度，否则内容面板拉大后可用地图只剩几十像素，
// 整条轨迹会被压得很小；这里只留一点边距，让轨迹铺满面板上方的可见区域。
const TRACK_TOP_PADDING = 16
const EARTH_METERS_PER_DEGREE = 111320

function encounterAvatar(person) {
  const key = person.avatar?.avatarKey || 'mika'
  const avatarUrl = person.avatar?.avatarUrl
  const portrait = person.avatarFramePaths?.[AVATAR_POSE.standing] || person.avatarPath || avatarUrl
  return {
    id: person.id,
    name: person.isMine ? '你' : person.avatar?.nickname || '附近同好',
    portrait: !portrait || portrait === `/static/avatars/${key}.png` ? `/static/chibi/${key}-0.png` : portrait,
    action: person.avatarFramePaths?.[AVATAR_POSE.wave] || ''
  }
}

Page({
  data: { failedCovers: {}, coverRatios: {}, headerCollapsed: false,
    latitude: 30.6510, longitude: 104.0650, scale: STREET_SCALE, mapSkew: 0, mapSettings: MAP_TILT_SETTINGS, mapTiltOpen: false,
    panelHeight: 400, dragging: false, collapsed: false, panelExpanded: false, safeBottom: 0, bottomBarHeight: LAYOUT.footer, panelBottom: LAYOUT.footer, topInset: 100,
    layout: LAYOUT, keyboardHeight: 0, searchFocused: false, viewMode: 'browse',
    query: '', activeCategory: '全部', categories: ['全部', '日常', '散步', '户外'], feedMode: 'people',
    items: EXAMPLES, cosplayers: [], ownProfile: null, markers: markersFor(EXAMPLES, 0), polylines: [], activeStopIndex: -1, selectedId: 0, selectedItem: null, selectedPerson: null, scrollTop: 0, scrollIntoView: '',
    ownMapMarker: null, deviceMapMarker: null, mapError: false, shoutOpen: false, shoutText: '', shoutBusy: false,
    shoutEmojis: shout.EMOJIS, shoutLimit: shout.LIMIT, shoutPublic: false, shoutKeyboardHeight: 0, shoutEffect: null, shoutReaction: null, shoutAvatarTarget: null,
    friendBusy: false, presenceBusy: false, presenceExpiryText: '', ownPresence: null, encounter: null
    ,loading: false, dataError: '', cursor: null, mapVisible: true, areaDirty: false, demoMode: api.config.demoMode
  },
  onLoad(options = {}) {
    const savedCenter = typeof getApp === 'function' && getApp().globalData.center
    if (savedCenter && Number.isFinite(savedCenter.latitude) && Number.isFinite(savedCenter.longitude)) {
      this.queryCenter = { latitude: savedCenter.latitude, longitude: savedCenter.longitude }
      this.setData({ latitude: savedCenter.latitude, longitude: savedCenter.longitude, scale: STREET_SCALE })
    }
    this.avatarFallback = { latitude: this.data.latitude, longitude: this.data.longitude }
    this.measure()
    this.initialPost = options.post
  },
  onShow() {
    this.hidden = false
    syncTabBar(this, 'home', { inset: this.data.safeBottom, visible: !this.data.keyboardHeight })
    if (!this.ready) return
    this.refreshPeopleMarkers()
    this.scheduleIdleAction()
    this.startOwnIdle()
    const app = getApp().globalData
    if (app.feedDirty) { app.feedDirty = false; this.fetchFeed() }
    const reloadPeople = app.presenceDirty && this.data.feedMode === 'people' && this.data.viewMode === 'browse'
    app.presenceDirty = false
    this.loadOwnPresence(reloadPeople)
  },
  onReady() {
    this.ready = true
    this.map = wx.createMapContext('main-map', this)
    this.startOwnIdle()
    getApp().globalData.presenceDirty = false
    this.loadOwnPresence(!this.initialPost)
    if (this.initialPost) this.openShared(this.initialPost)
  },
  onResize() {
    const info = wx.getWindowInfo()
    // 键盘不改变基础窗口尺寸；横竖屏变化仍需重新布局。
    if ((this.data.searchFocused || this.data.keyboardHeight) && info.windowWidth === this.windowWidth) return
    this.measure()
  },
  onHide() {
    this.hidden = true
    this.clearShoutEffect()
    if (this.data.shoutOpen) this.setData({ shoutOpen: !!this.choosingShoutPlace, shoutKeyboardHeight: 0 })
    this.locationRequest = null
    this.recenterVersion = (this.recenterVersion || 0) + 1
    this.cancelEncounter()
    this.stopIdleAction()
    this.stopFuzzyFollow()
    if (this.drag) this.settleDrag(true)
    if (this.data.searchFocused) this.finishSearch({ adjustMap: false })
    clearTimeout(this.mapFitTimer)
  },
  onUnload() { this.disposed = true; this.clearShoutEffect(); this.cancelEncounter(); this.stopIdleAction(); this.stopFuzzyFollow(); clearTimeout(this.mapFitTimer); clearTimeout(this.searchTimer); this.feedVersion = (this.feedVersion || 0) + 1 },
  peopleMarkers(people, selectedId) {
    return cosplayerMarkersFor(people.filter(person => !person.isMine), selectedId,
      person => person.id === this.wavingPersonId ? AVATAR_POSE.wave : AVATAR_POSE.standing)
  },
  refreshPeopleMarkers() {
    if (this.avatarFallback && typeof getApp === 'function') {
      const isWaving = this.data.cosplayers.some(person => person.isMine && person.id === this.wavingPersonId)
      ownAvatar.render(this, this.walkPose || (isWaving ? AVATAR_POSE.wave : AVATAR_POSE.standing))
    }
    if (this.data.feedMode === 'people' && this.data.mapVisible && this.data.cosplayers.length) {
      this.setData({ markers: this.peopleMarkers(this.data.cosplayers, this.data.selectedId) })
    }
  },
  scheduleIdleAction() {
    clearTimeout(this.idleActionTimer)
    this.idleActionTimer = setTimeout(() => {
      if (this.disposed) return
      if (this.data.feedMode === 'people' && this.data.mapVisible && !this.data.mapError && !this.isWalking) {
        const candidates = this.data.cosplayers.filter(person => person.avatarFramePaths?.[AVATAR_POSE.wave])
        if (candidates.length) {
          this.wavingPersonId = candidates[Math.floor(Math.random() * candidates.length)].id
          this.refreshPeopleMarkers()
          this.idleActionTimer = setTimeout(() => {
            this.wavingPersonId = null
            this.refreshPeopleMarkers()
            this.scheduleIdleAction()
          }, 650)
          return
        }
      }
      this.scheduleIdleAction()
    }, 2200 + Math.floor(Math.random() * 2300))
  },
  stopIdleAction() {
    clearTimeout(this.idleActionTimer)
    clearInterval(this.ownIdleTimer)
    this.idleFrame = 0
    this.wavingPersonId = null
  },
  startOwnIdle() {
    clearInterval(this.ownIdleTimer)
    this.ownIdleTimer = setInterval(() => {
      if (this.hidden || this.isWalking || this.data.encounter || !this.data.mapVisible
        || this.data.viewMode === 'detail' || this.data.shoutOpen) return
      ownAvatar.advanceIdle(this)
    }, 320)
  },
  ...panelMethods,
  navigationTap(event) {
    if (typeof getApp === 'function') getApp().globalData.center = this.queryCenter || { latitude: this.data.latitude, longitude: this.data.longitude }
    navigate(event.detail.value)
  },
  switchToPeople() {
    this.clearShoutEffect()
    this.locationRequest = null
    this.setData({ feedMode: 'people', selectedPerson: null, selectedItem: null, selectedId: 0, viewMode: 'browse', query: '', polylines: [], activeStopIndex: -1, markers: this.peopleMarkers(this.data.cosplayers, 0) })
    if (this.map) this.locate()
    this.loadPeople()
  },
  switchToPosts() {
    this.clearShoutEffect()
    clearTimeout(this.mapFitTimer)
    this.recenterVersion = (this.recenterVersion || 0) + 1
    this.setData({ feedMode: 'posts', selectedPerson: null, selectedItem: null, selectedId: 0, viewMode: 'browse', query: '', polylines: [], activeStopIndex: -1, markers: markersFor(this.data.items, 0) })
    this.locateDevice(false)
    this.fetchFeed()
  },
  swipeStart(event) {
    const touch = event.touches && event.touches[0]
    if (!touch) return
    this.swipeGesture = { x: touch.clientX, y: touch.clientY, time: Date.now() }
  },
  swipeCancel() { this.swipeGesture = null },
  swipeEnd(event) {
    const start = this.swipeGesture
    this.swipeGesture = null
    if (!start || this.data.viewMode !== 'browse') return
    const touch = event.changedTouches && event.changedTouches[0]
    if (!touch) return
    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    if (Date.now() - start.time > 1000 || Math.abs(dx) < 44 || Math.abs(dx) < Math.abs(dy) * 1.3) return
    if (dx < 0 && this.data.feedMode === 'people') this.switchToPosts()
    else if (dx > 0 && this.data.feedMode === 'posts') this.switchToPeople()
  },
  searchFocus() {
    if (this.data.searchFocused || this.data.viewMode !== 'browse') return
    clearTimeout(this.mapFitTimer)
    this.drag = null
    this.relayout(1, { searchFocused: true })
  },
  keyboardChanged(event) {
    const height = Math.max(0, event.detail.height || 0)
    if (height && !this.data.searchFocused) return
    if (!height) { if (this.data.keyboardHeight) this.finishSearch(); return }
    this.relayout(1, { keyboardHeight: height })
  },
  finishSearch({ adjustMap = true } = {}) {
    if (!this.data.searchFocused && !this.data.keyboardHeight) return
    this.relayout(1, { searchFocused: false, keyboardHeight: 0 })
    if (adjustMap) this.scheduleMapFit()
  },
  confirmSearch() {
    this.finishSearch()
    wx.hideKeyboard({})
  },
  search(event) { this.setData({ query: event.detail.value }); this.filter() },
  clearSearch() { this.setData({ query: '' }); this.filter() },
  resetFilters() { this.setData({ query: '', activeCategory: '全部' }); this.filter() },
  category(event) { this.setData({ activeCategory: event.currentTarget.dataset.category }); this.filter() },
  categorySwipeStart(event) {
    const touch = event.touches && event.touches[0]
    if (!touch) return
    this.categorySwipeGesture = { x: touch.clientX, y: touch.clientY, time: Date.now() }
  },
  categorySwipeCancel() { this.categorySwipeGesture = null },
  categorySwipeEnd(event) {
    const start = this.categorySwipeGesture
    this.categorySwipeGesture = null
    if (!start || this.data.viewMode !== 'browse') return
    const touch = event.changedTouches && event.changedTouches[0]
    if (!touch) return
    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    if (Date.now() - start.time > 1000 || Math.abs(dx) < 30 || Math.abs(dx) < Math.abs(dy) * 1.3) return
    if (this.data.feedMode === 'people') {
      if (dx < 0) this.switchToPosts()
      return
    }
    const categories = this.data.categories
    const index = categories.indexOf(this.data.activeCategory)
    if (index < 0) return
    if (dx > 0 && index === 0) { this.switchToPeople(); return }
    const next = index + (dx < 0 ? 1 : -1)
    if (next < 0 || next >= categories.length) return
    this.setData({ activeCategory: categories[next] })
    this.filter()
  },
  filter() {
    if (this.data.feedMode === 'people') {
      const query = this.data.query.trim().toLowerCase()
      const cosplayers = (this.allCosplayers || []).filter(person => person.isMine || `${person.avatar?.nickname || ''} ${(person.avatar?.tags || []).join(' ')} ${person.shout || ''} ${person.place || ''}`.toLowerCase().includes(query))
      const selectedPerson = cosplayers.find(person => person.id === this.data.selectedId) || null
      this.setData({ cosplayers, selectedPerson, selectedId: selectedPerson ? selectedPerson.id : 0, markers: this.peopleMarkers(cosplayers, selectedPerson?.id || 0) })
      this.resetScroll()
      return
    }
    if (!api.config.demoMode) {
      this.feedVersion = (this.feedVersion || 0) + 1
      clearTimeout(this.searchTimer)
      this.searchTimer = setTimeout(() => this.fetchFeed(), 300)
      return
    }
    const query = this.data.query.trim().toLowerCase()
    const source = this.posts || EXAMPLES
    const items = source.filter(item => (this.data.activeCategory === '全部' || item.category === this.data.activeCategory) && `${item.title}${item.text}${item.place}`.toLowerCase().includes(query))
    const selectedItem = items.find(item => item.id === this.data.selectedId) || null
    this.setData({ items, selectedItem, selectedId: selectedItem ? selectedItem.id : 0, viewMode: selectedItem ? this.data.viewMode : 'browse', markers: markersFor(items, selectedItem ? selectedItem.id : 0), polylines: selectedItem && selectedItem.kind === 'footprint' && selectedItem.track ? selectedItem.track.polyline || [] : [] })
    this.relayout(this.data.searchFocused ? 1 : this.panelStop)
    this.resetScroll()
    this.scheduleMapFit()
  },
  scrolled(event) {
    const top = Math.max(0, event.detail.scrollTop || 0)
    const previous = this.scrollPosition || 0
    this.scrollPosition = top
    if (this.data.feedMode !== 'posts') return
    const delta = top - previous
    // 列表向下浏览时收起分类行，回到顶部或向上回滚时展开。
    if (top <= 6) { if (this.data.headerCollapsed) this.setData({ headerCollapsed: false }); return }
    if (delta > 6 && !this.data.headerCollapsed) this.setData({ headerCollapsed: true })
    else if (delta < -6 && this.data.headerCollapsed) this.setData({ headerCollapsed: false })
  },
  resetScroll(anchor = '') {
    // 先同步实际滚动位置，确保重复筛选时 scroll-top=0 仍会触发滚动。
    this.setData({ scrollTop: this.scrollPosition || 0, scrollIntoView: '', headerCollapsed: false }, () => {
      if (!this.disposed) this.setData({ scrollTop: 0, scrollIntoView: anchor })
    })
    this.scrollPosition = 0
  },
  selectItem(event) {
    this.selectPoint(api.config.demoMode ? Number(event.currentTarget.dataset.id) : event.currentTarget.dataset.id)
  },
  async mapTap(event) {
    if (this.data.shoutOpen || this.data.encounter || this.data.feedMode !== 'people' || this.data.viewMode !== 'browse') return
    this.clearShoutEffect()
    const { latitude, longitude } = event.detail || {}
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return
    await this.prepareAndWalk({ latitude, longitude })
  },
  markerTap(event) {
    if (Number(event.detail.markerId) === ownAvatar.OWN_MARKER_ID) {
      if (this.data.shoutOpen) this.tapShoutAvatar()
      else this.openShout()
      return
    }
    if (this.data.feedMode === 'people') {
      const person = this.data.cosplayers.find(row => (row.markerId || row.id) === event.detail.markerId)
      if (!person) return
      if (person.isMine) { this.selectPerson({ currentTarget: { dataset: { id: person.id } } }); return }
      this.prepareAndWalk({ latitude: person.latitude, longitude: person.longitude }, person)
      return
    }
    const item = this.data.items.find(row => (row.markerId || row.id) === Number(event.detail.markerId)); if (item) this.selectPoint(item.id)
  },
  assignPeople(items) {
    this.personMarkerIds = this.personMarkerIds || new Map()
    this.nextPersonMarker = this.nextPersonMarker || 10001
    return items.map(item => { if (!this.personMarkerIds.has(item.id)) this.personMarkerIds.set(item.id, this.nextPersonMarker++); return { ...item, expiresAt: item.expiresAt || Date.now() + 60 * 60 * 1000, markerId: this.personMarkerIds.get(item.id) } })
  },
  async loadPeople() {
    const version = this.peopleVersion = (this.peopleVersion || 0) + 1
    if (!api.config.demoMode && !api.config.envId) { this.setData({ dataError: '云环境还未配置，地图暂时无法加载真实 Cos 同好。' }); return }
    this.setData({ loading: true, dataError: '' })
    try {
      const result = await api.request('presence.nearby', { center: this.queryCenter || { latitude: this.data.latitude, longitude: this.data.longitude } })
      if (this.disposed || version !== this.peopleVersion || this.isWalking) return
      this.allCosplayers = this.assignPeople(result.items || []).sort((a, b) => Number(b.isMine) - Number(a.isMine))
      const query = this.data.query.trim().toLowerCase()
      const cosplayers = this.allCosplayers.filter(person => person.isMine || `${person.avatar?.nickname || ''} ${(person.avatar?.tags || []).join(' ')} ${person.shout || ''} ${person.place || ''}`.toLowerCase().includes(query))
      if (this.data.feedMode !== 'people') return
      this.setData({ cosplayers, markers: this.peopleMarkers(cosplayers, 0), selectedPerson: null, selectedId: 0, viewMode: 'browse', dataError: '', areaDirty: false }, () => avatarCache.loadAll(cosplayers, (id, paths) => {
        if (this.disposed || version !== this.peopleVersion || this.data.feedMode !== 'people') return
        const avatarFramePaths = Array.isArray(paths) ? paths : [paths]
        this.allCosplayers = (this.allCosplayers || []).map(person => person.id === id ? { ...person, avatarFramePaths, avatarPath: avatarFramePaths[0] } : person)
        const visible = this.data.cosplayers.map(person => person.id === id ? { ...person, avatarFramePaths, avatarPath: avatarFramePaths[0] } : person)
        this.setData({ cosplayers: visible, markers: this.peopleMarkers(visible, this.data.selectedId), selectedPerson: this.data.selectedPerson?.id === id ? { ...this.data.selectedPerson, avatarFramePaths, avatarPath: avatarFramePaths[0] } : this.data.selectedPerson })
      }))
      this.resetScroll()
      this.scheduleMapFit()
    } catch (error) { if (!this.disposed && version === this.peopleVersion) this.setData({ dataError: error.message }) }
    finally { if (!this.disposed && version === this.peopleVersion) this.setData({ loading: false }) }
  },
  async loadOwnPresence(reloadPeople = true) {
    const version = this.ownPresenceVersion = (this.ownPresenceVersion || 0) + 1
    const own = await ownAvatar.load(this)
    if (!own || version !== this.ownPresenceVersion || this.isWalking) return
    const active = own.presence
    this.setData({ ownPresence: active, ownProfile: own.profile })
    const point = ownAvatar.position()
    this.walkPosition = active ? point : null
    if (!this.avatarCentered && point) {
      this.avatarCentered = true
      if (!this.initialPost && this.data.feedMode === 'people' && this.data.viewMode === 'browse') {
        this.queryCenter = point
        applyAvatarView(this, point, 'scale', STREET_SCALE)
      }
    }
    if (active?.movementMode === 'fuzzy') {
      this.lastBlurCell = blurLocation(active.latitude, active.longitude).cellKey
      this.startFuzzyFollow()
    } else this.stopFuzzyFollow()
    if (reloadPeople && this.data.feedMode === 'people') await this.loadPeople()
  },
  async prepareAndWalk(destination, handshakePerson = null) {
    if (this.data.presenceBusy || this.data.shoutBusy || this.data.encounter) return
    this.clearShoutEffect()
    const publicWalk = !!this.data.ownPresence?.active && this.data.ownPresence.expiresAt > Date.now()
    if (handshakePerson && !publicWalk) {
      wx.showToast({ title: '开启地图出现后即可和同好握手', icon: 'none' })
      return
    }
    if (!handshakePerson) wx.showToast({ title: '形象正在走过去', icon: 'none', duration: 900 })
    await this.walkOwnAvatarTo(destination, handshakePerson, publicWalk)
  },
  startFuzzyFollow() {
    this.stopFuzzyFollow()
    if (api.config.demoMode || this.data.ownPresence?.movementMode !== 'fuzzy') return
    this.runFuzzyLocation()
    this.fuzzyTimer = setInterval(() => this.runFuzzyLocation(), 30000)
  },
  stopFuzzyFollow() { clearInterval(this.fuzzyTimer); this.fuzzyTimer = null },
  runFuzzyLocation() {
    if (this.fuzzyUpdating) return this.fuzzyUpdatePromise || Promise.resolve()
    this.fuzzyUpdatePromise = this.updateFuzzyLocation()
    return this.fuzzyUpdatePromise
  },
  async updateFuzzyLocation() {
    if (this.fuzzyUpdating || this.disposed || this.data.shoutBusy || this.data.presenceBusy || this.data.ownPresence?.movementMode !== 'fuzzy') return
    this.fuzzyUpdating = true
    try {
      const location = await new Promise((resolve, reject) => wx.getLocation({ type: 'gcj02', success: resolve, fail: reject }))
      if (this.disposed || this.data.ownPresence?.movementMode !== 'fuzzy') return
      const blurred = blurLocation(location.latitude, location.longitude)
      if (blurred.cellKey === this.lastBlurCell) return
      const point = { latitude: blurred.latitude, longitude: blurred.longitude, place: '约500米范围', mode: 'current', movementMode: 'fuzzy', shout: this.data.ownPresence.shout || '' }
      const result = await api.request('presence.set', point)
      if (this.disposed) return
      this.clearShoutEffect()
      this.lastBlurCell = blurred.cellKey
      this.queryCenter = { latitude: point.latitude, longitude: point.longitude }
      const cosplayers = this.data.cosplayers.map(person => person.isMine ? { ...person, ...point, active: true, expiresAt: result.expiresAt } : person)
      this.allCosplayers = (this.allCosplayers || []).map(person => person.isMine ? { ...person, ...point, active: true, expiresAt: result.expiresAt } : person)
      this.setData({ ownPresence: { ...this.data.ownPresence, ...point, active: true, expiresAt: result.expiresAt }, cosplayers, markers: this.peopleMarkers(cosplayers, this.data.selectedId) })
      ownAvatar.setPresence(this, this.data.ownPresence)
    } catch (_) {
      // A temporary location failure leaves the last coarse position active.
    } finally { this.fuzzyUpdating = false }
  },
  async walkOwnAvatarTo(destination, handshakePerson = null, publicWalk = true) {
    if (this.data.presenceBusy) return
    const encounterVersion = this.encounterVersion
    this.stopFuzzyFollow()
    this.peopleVersion = (this.peopleVersion || 0) + 1
    this.ownPresenceVersion = (this.ownPresenceVersion || 0) + 1
    this.isWalking = true
    this.setData({ presenceBusy: true })
    if (this.fuzzyUpdating && this.fuzzyUpdatePromise) await this.fuzzyUpdatePromise
    const presence = this.data.ownPresence
    const own = this.data.cosplayers.find(person => person.isMine) || { isMine: true, avatar: this.data.ownProfile }
    const start = publicWalk ? this.walkPosition || (presence?.active ? ownAvatar.position() : null) : ownAvatar.position()
    if (!start) {
      this.isWalking = false
      this.setData({ presenceBusy: false })
      wx.showToast({ title: '你的形象还未加载出来，请再点一次地图', icon: 'none' })
      return
    }
    const runId = this.walkRunId = (this.walkRunId || 0) + 1
    let target = { latitude: destination.latitude, longitude: destination.longitude }
    const latMeters = (target.latitude - start.latitude) * 111320
    const lonMeters = (target.longitude - start.longitude) * 111320 * Math.cos(start.latitude * Math.PI / 180)
    const distance = Math.sqrt(latMeters * latMeters + lonMeters * lonMeters)
    if (handshakePerson && distance > 14) {
      const ratio = 10 / distance
      target = { latitude: target.latitude - (target.latitude - start.latitude) * ratio, longitude: target.longitude - (target.longitude - start.longitude) * ratio }
    }
    if (publicWalk) this.walkPosition = start
    this.walkTarget = target
    this.setData({ loading: false })
    if (publicWalk) this.setData({ ownPresence: { ...presence, movementMode: 'virtual' } })
    try {
      const duration = travelDuration(distance)
      if (duration) await this.animateOwnMarker(own, start, target, duration, publicWalk)
      if (this.disposed || runId !== this.walkRunId) return
      this.walkPose = null
      this.walkFrame = null
      this.walkCycleFrame = null
      this.idleFrame = 0
      if (!publicWalk) { ownAvatar.walk(this, target); return }
      this.walkPosition = target
      const point = { ...this.data.ownPresence, ...target, mode: 'current', movementMode: 'virtual' }
      this.queryCenter = { latitude: target.latitude, longitude: target.longitude }
      const cosplayers = this.data.cosplayers.map(person => person.isMine ? { ...person, ...target, movementMode: 'virtual', place: point.place } : person)
      this.allCosplayers = (this.allCosplayers || []).map(person => person.isMine ? { ...person, ...target, movementMode: 'virtual', place: point.place } : person)
      this.setData({ ownPresence: { ...point, active: true }, cosplayers })
      ownAvatar.setPresence(this, this.data.ownPresence)
      this.refreshPeopleMarkers()
      getApp().globalData.presenceDirty = true
      const result = await api.request('presence.set', point)
      if (this.disposed || runId !== this.walkRunId) return
      this.setData({ ownPresence: { ...this.data.ownPresence, expiresAt: result.expiresAt } })
      ownAvatar.setPresence(this, this.data.ownPresence)
      if (handshakePerson && encounterVersion === this.encounterVersion && this.data.feedMode === 'people' && this.data.viewMode === 'browse') {
        this.showEncounter(own, handshakePerson)
      }
    } catch (error) { if (!this.disposed) api.toast(error) }
    finally {
      if (runId === this.walkRunId) {
        this.isWalking = false
        this.walkFrame = null
        this.walkCycleFrame = null
        this.walkTarget = null
        if (this.walkPose) {
          this.walkPose = null
          if (!this.disposed) {
            this.refreshPeopleMarkers()
            ownAvatar.render(this)
          }
        }
      }
      if (!this.disposed && runId === this.walkRunId) this.setData({ presenceBusy: false })
    }
  },
  showEncounter(own, target) {
    const person = this.data.cosplayers.find(row => row.id === target.id) || target
    const highFive = ownAvatar.actionFrames('highFive')
    const avatars = [encounterAvatar(own), encounterAvatar(person)]
    const fullBody = ownAvatar.actionFrames('idle')?.[0]
    if (this.data.ownMapModelPath || fullBody) {
      avatars[0] = { ...avatars[0], portrait: fullBody || '', action: '' }
    }
    if (highFive) {
      avatars[0] = { ...avatars[0], portrait: highFive[0], action: '' }
      let frame = 0
      clearInterval(this.encounterFrameTimer)
      this.encounterFrameTimer = setInterval(() => {
        if (this.disposed || !this.data.encounter || frame >= highFive.length - 1) return
        frame += 1
        this.setData({ 'encounter.avatars[0].portrait': highFive[frame] })
      }, ENCOUNTER_DURATION / 4)
    }
    this.setData({ encounter: { duration: ENCOUNTER_DURATION, avatars } })
    if (typeof wx.vibrateShort === 'function') wx.vibrateShort({ type: 'light' })
    this.encounterTimer = setTimeout(() => {
      clearInterval(this.encounterFrameTimer)
      if (this.disposed || !this.data.encounter) return
      this.setData({ encounter: null })
      if (this.data.feedMode === 'people' && this.data.viewMode === 'browse') {
        this.showPerson(this.data.cosplayers.find(row => row.id === person.id) || person)
      }
    }, ENCOUNTER_DURATION)
  },
  cancelEncounter() {
    this.encounterVersion = (this.encounterVersion || 0) + 1
    clearTimeout(this.encounterTimer)
    clearInterval(this.encounterFrameTimer)
    if (this.data.encounter && !this.disposed) this.setData({ encounter: null })
  },
  encounterTap() {},
  async animateOwnMarker(own, start, target, duration, publicWalk) {
    return this.animateOwnMarkerFallback(start, target, duration, publicWalk)
  },
  async animateOwnMarkerFallback(start, target, duration, publicWalk = true) {
    ownAvatar.faceMovement(start, target)
    const cycles = Math.max(1, Math.round(duration / 650))
    const cycleFrames = cycles * WALK_FRAMES
    const steps = Math.max(cycleFrames, Math.ceil(duration / 36))
    const beganAt = Date.now()
    const ramp = .12
    for (let step = 0; step <= steps; step += 1) {
      if (this.disposed || !this.isWalking) return false
      const arrived = step === steps
      this.walkCycleFrame = arrived ? WALK_SETTLE_FRAME : Math.floor(step * cycleFrames / steps) % WALK_FRAMES
      this.walkFrame = arrived ? 0 : Math.floor(this.walkCycleFrame * 4 / WALK_FRAMES)
      this.walkPose = this.walkFrame % 2 ? AVATAR_POSE.walkB : AVATAR_POSE.walkA
      const t = step / steps
      // Short acceleration and braking ramps keep middle steps at an even pace.
      const distanceAt = progress => progress * progress / (2 * ramp * (1 - ramp))
      const ratio = t < ramp ? distanceAt(t) : t > 1 - ramp ? 1 - distanceAt(1 - t) : (t - ramp / 2) / (1 - ramp)
      const position = { latitude: start.latitude + (target.latitude - start.latitude) * ratio, longitude: start.longitude + (target.longitude - start.longitude) * ratio }
      if (publicWalk) this.walkPosition = position
      ownAvatar.walk(this, position, this.walkPose)
      const delay = arrived ? 45 : Math.max(0, beganAt + (step + 1) * duration / steps - Date.now())
      await new Promise(resolve => setTimeout(resolve, delay))
    }
    return true
  },
  selectPerson(event) {
    const person = this.data.cosplayers.find(row => row.id === event.currentTarget.dataset.id)
    if (!person) return
    if (person.isMine) { this.openOwnSettings(); return }
    this.showPerson(person)
  },
  focusPost(event) {
    const item = this.data.items.find(row => row.id === event.currentTarget.dataset.id)
    if (!item) return
    this.setData({ selectedId: item.id, markers: markersFor(this.data.items, item.id) })
    this.scheduleMapFit(item)
  },
  coverFailed(event) { this.setData({ failedCovers: { ...this.data.failedCovers, [event.currentTarget.dataset.id]: true } }) },
  coverLoaded(event) {
    const { width, height } = event.detail || {}
    if (!(width > 0) || !(height > 0)) return
    const ratio = Math.min(1.5, Math.max(0.6, height / width))
    this.setData({ [`coverRatios.${event.currentTarget.dataset.id}`]: Math.round(100 / ratio) })
  },
  async postAction(event) {
    if (this.data.postBusy) return
    const { id, action } = event.currentTarget.dataset
    const item = this.data.items.find(row => row.id === id)
    if (!item || !['like.set', 'favorite.set'].includes(action)) return
    this.setData({ postBusy: true })
    try {
      await api.ensureProfile()
      await api.request(action, { id, active: action === 'like.set' ? !item.liked : !item.saved })
      const updated = api.decorate(await api.request('content.get', { id }))
      if (!this.disposed) this.setData({ items: this.data.items.map(row => row.id === id ? { ...row, ...updated } : row) })
    } catch (error) { api.toast(error) }
    finally { if (!this.disposed) this.setData({ postBusy: false }) }
  },
  openOwnSettings() { openProfileSettings() },
  showPerson(person) {
    this.finishSearch({ adjustMap: false }); this.drag = null; wx.hideKeyboard({})
    this.relayout(1, { viewMode: 'person', peek: false, selectedId: person.id, selectedPerson: person, selectedItem: null, markers: this.peopleMarkers(this.data.cosplayers, person.id), presenceExpiryText: this.expiryText(person.expiresAt), polylines: [] })
    this.scheduleMapFit(person)
  },
  expiryText(timestamp) { const minutes = Math.max(1, Math.ceil((timestamp - Date.now()) / 60000)); return minutes >= 60 ? `${Math.floor(minutes / 60)} 小时` : `${minutes} 分钟` },
  async friendAction() {
    const person = this.data.selectedPerson
    if (!person || this.data.friendBusy || person.friendStatus === 'accepted' || person.friendStatus === 'pending') return
    this.setData({ friendBusy: true })
    try { await api.ensureProfile(); const result = await api.request('friend.request', { userId: person.id }); const selectedPerson = { ...person, friendStatus: result.status }; this.setData({ selectedPerson, cosplayers: this.data.cosplayers.map(row => row.id === person.id ? selectedPerson : row) }); wx.showToast({ title: result.status === 'accepted' ? '你们已经是好友' : '好友申请已发送', icon: 'none' }) }
    catch (error) { api.toast(error) }
    finally { if (!this.disposed) this.setData({ friendBusy: false }) }
  },
  async stopPresence() {
    if (this.data.presenceBusy || this.data.shoutBusy) return
    this.setData({ presenceBusy: true })
    try { await api.request('presence.off'); this.stopFuzzyFollow(); this.walkPosition = null; ownAvatar.setPresence(this, null); this.setData({ ownPresence: null, selectedPerson: null, viewMode: 'browse' }); await this.loadPeople(); wx.showToast({ title: '已从地图隐去', icon: 'success' }) }
    catch (error) { api.toast(error) }
    finally { if (!this.disposed) this.setData({ presenceBusy: false }) }
  },
  publicShoutPresence() {
    const presence = this.data.ownPresence
    return presence?.active && presence.expiresAt > Date.now() ? presence : null
  },
  openShout() {
    if (this.data.shoutBusy || this.data.shoutOpen) return
    this.clearShoutEffect()
    this.finishSearch({ adjustMap: false })
    this.setData({ shoutOpen: true, shoutPublic: !!this.publicShoutPresence(), shoutKeyboardHeight: 0 })
    this.projectCombo()
  },
  tapShoutAvatar() {
    if (this.data.shoutOpen && !this.data.shoutBusy) this.tapCombo('❤️')
  },
  async chooseShoutVisibility() {
    if (!this.data.shoutOpen || this.shoutAudienceMenu || this.data.presenceBusy || this.data.shoutBusy) return
    this.shoutAudienceMenu = true
    let choice
    try {
      const menu = await wx.showActionSheet({ itemList: ['仅自己可见', '附近同好可见'] })
      choice = menu.tapIndex
    } catch (_) { return }
    finally { this.shoutAudienceMenu = false }
    if (this.disposed || !this.data.shoutOpen || (choice !== 0 && choice !== 1)) return
    const makePublic = choice === 1
    if (makePublic === !!this.publicShoutPresence()) return
    await this.setShoutVisibility(makePublic)
  },
  async setShoutVisibility(makePublic) {
    if (this.data.presenceBusy || this.data.shoutBusy) return
    this.setData({ presenceBusy: true })
    try {
      if (this.fuzzyUpdating) await this.fuzzyUpdatePromise
      let presence = null
      if (makePublic) {
        await api.ensureProfile()
        if (this.disposed || !this.data.shoutOpen) return
        const point = await this.chooseShoutPlace()
        if (this.disposed || !point || !this.data.shoutOpen) return
        const payload = { ...point, mode: 'place', movementMode: 'stationary', shout: '' }
        const result = await api.request('presence.set', payload)
        presence = { ...payload, active: true, expiresAt: result.expiresAt }
      } else await api.request('presence.off')
      if (this.disposed) return
      this.ownPresenceVersion = (this.ownPresenceVersion || 0) + 1
      this.stopFuzzyFollow()
      this.walkPosition = presence ? { latitude: presence.latitude, longitude: presence.longitude } : null
      this.setData({ ownPresence: presence, shoutPublic: makePublic })
      ownAvatar.setPresence(this, presence)
      this.resetCombo()
      if (this.data.shoutOpen) this.projectCombo()
      if (this.data.feedMode === 'people') this.loadPeople()
      wx.showToast({ title: makePublic ? '附近同好可见' : '已切换为仅自己可见', icon: 'none' })
    } catch (error) {
      if (!this.disposed) api.toast(error)
    } finally {
      if (!this.disposed) this.setData({ presenceBusy: false })
    }
  },
  async chooseShoutPlace() {
    if (api.config.demoMode) return { ...(ownAvatar.position() || this.avatarFallback), place: '地图位置（演示）' }
    if (this.data.shoutKeyboardHeight) wx.hideKeyboard?.({ fail() {} })
    this.choosingShoutPlace = true
    try {
      const point = await wx.chooseLocation({})
      return { latitude: point.latitude, longitude: point.longitude, place: point.name || point.address || '选定地点' }
    } catch (error) {
      if (!/cancel|取消/i.test(error?.errMsg || '')) wx.showToast({ title: '无法选择地点，请检查定位权限', icon: 'none' })
      return null
    } finally { this.choosingShoutPlace = false }
  },
  closeShout() {
    this.resetCombo()
    if (this.data.shoutKeyboardHeight) wx.hideKeyboard?.({ fail() {} })
    this.setData({ shoutOpen: false, shoutKeyboardHeight: 0 })
  },
  noopTap() {},
  resetCombo,
  tapCombo,
  projectCombo,
  shoutKeyboardChanged(event) {
    if (this.data.shoutOpen) this.setData({ shoutKeyboardHeight: Math.max(0, event.detail.height || 0) })
  },
  shoutInput(event) { if (!this.data.shoutBusy) this.setData({ shoutText: event.detail.value }) },
  quickEmoji(event) {
    if (!this.data.shoutBusy) this.tapCombo(event.currentTarget.dataset.text)
  },
  quickShout(event) {
    if (this.data.shoutBusy) return
    const draft = shout.append(this.data.shoutText, event.currentTarget.dataset.text)
    if (draft === null) {
      wx.showToast({ title: '喊话框已满，最多 80 字', icon: 'none' })
      return
    }
    this.setData({ shoutText: draft })
  },
  async publishShout() {
    if (!this.data.shoutOpen || this.data.shoutBusy) return
    const text = this.data.shoutText.trim()
    if (!text) { wx.showToast({ title: '先写一句想说的话', icon: 'none' }); return }
    if (text.length > shout.LIMIT) { wx.showToast({ title: '最多可以输入 80 字', icon: 'none' }); return }
    if (this.data.presenceBusy) { wx.showToast({ title: '等形象停下后再发送', icon: 'none' }); return }
    const mayPublish = this.data.shoutPublic
    this.setData({ shoutBusy: true })
    try {
      if (mayPublish && this.fuzzyUpdating) await this.fuzzyUpdatePromise
      if (this.disposed) return
      const presence = mayPublish && this.publicShoutPresence()
      if (presence) {
        const result = await api.request('presence.set', { ...presence, shout: text })
        if (this.disposed) return
        this.ownPresenceVersion = (this.ownPresenceVersion || 0) + 1
        const ownPresence = { ...presence, shout: text, expiresAt: result.expiresAt }
        const refreshShout = people => people.map(person => person.isMine ? { ...person, shout: text, expiresAt: result.expiresAt } : person)
        if (this.allCosplayers) this.allCosplayers = refreshShout(this.allCosplayers)
        this.setData({ ownPresence, cosplayers: refreshShout(this.data.cosplayers) })
        ownAvatar.setPresence(this, ownPresence)
      } else {
        this.privateShout = text
        ownAvatar.render(this, this.walkPose)
      }
      this.setData({ shoutText: '' })
      this.closeShout()
      if (!presence) wx.showToast({ title: '仅自己可见', icon: 'none' })
      this.playShoutEffect(text)
    } catch (error) { if (!this.disposed) api.toast(error) }
    finally { if (!this.disposed) this.setData({ shoutBusy: false }) }
  },
  clearShoutEffect() {
    this.resetCombo()
    this.shoutEffectVersion = (this.shoutEffectVersion || 0) + 1
    clearTimeout(this.shoutEffectTimer)
    if (!this.disposed && this.data.shoutEffect) {
      this.setData({ shoutEffect: null })
      ownAvatar.render(this, this.walkPose)
    }
  },
  async playShoutEffect(text) {
    this.clearShoutEffect()
    const version = this.shoutEffectVersion
    const mode = this.data.feedMode
    const visible = () => !this.disposed && !this.hidden && this.data.mapVisible && !this.data.mapError
      && !this.data.shoutOpen && !this.data.dragging && this.data.viewMode === 'browse'
      && this.data.feedMode === mode && this.shoutEffectVersion === version
    const marker = mode === 'people' ? this.data.ownMapMarker : this.data.deviceMapMarker
    if (!marker || !visible()) return
    const point = await shout.screenPoint(this.map, marker, this.windowWidth, this.windowHeight)
    if (!point || !visible()) return
    const head = point.y - marker.height * (marker.anchor?.y ?? .5)
    const mapBottom = this.windowHeight - this.data.panelHeight - this.data.panelBottom
    if (point.x < 8 || point.x > this.windowWidth - 8 || head < this.data.topInset || point.y > mapBottom) return
    const margin = Math.min(114, this.windowWidth / 2)
    const bubbleX = Math.max(margin, Math.min(point.x, this.windowWidth - margin)) - point.x
    this.setData({ shoutEffect: { mode, text, x: point.x, y: head - 4, bubbleX, particles: shout.particles(text) } })
    ownAvatar.render(this, this.walkPose)
    this.shoutEffectTimer = setTimeout(() => this.clearShoutEffect(), shout.EFFECT_DURATION)
  },
  openPresenceSettings() { navigate('profile', { presence: true }) },
  selectPoint(id) {
    const item = this.data.items.find(value => value.id === id)
    if (!item) return
    if (this.data.viewMode === 'detail' && this.data.selectedId === id) return
    this.finishSearch({ adjustMap: false })
    this.drag = null
    wx.hideKeyboard({})
    const footprint = item.kind === 'footprint' && item.track ? item.track : null
    this.relayout(1, {
      viewMode: 'detail', peek: !!footprint, selectedId: item.id, selectedItem: item, selectedPerson: null,
      markers: footprint ? footprint.markers : markersFor(this.data.items, item.id),
      polylines: footprint ? footprint.polyline || [] : [],
      activeStopIndex: -1
    })
    if (footprint) {
      // 面板正收起，等动画结束后再按真实可见区域取景。
      this.schedulePanelFit()
      this.loadTrackRoute(item)
    } else this.scheduleMapFit(item)
    if (!api.config.demoMode) {
      api.request('content.get', { id }).then(value => { if (!this.disposed && this.data.selectedId === id) this.detailChanged({ detail: api.decorate(value) }) }).catch(error => { if (!this.disposed && this.data.selectedId === id) { this.returnToBrowse(); api.toast(error) } })
    }
  },
  async loadTrackRoute(item) {
    if (!item.track?.points?.length) return
    const { path, stops } = await route.walkingTrack(item.track.points)
    if (this.disposed || this.data.selectedId !== item.id || this.data.viewMode !== 'detail' || path.length < 2) return
    const points = stops.length === item.track.points.length ? stops : item.track.points
    const track = { ...item.track, path, points, markers: api.trackMarkers(points) }
    const selectedItem = this.data.selectedItem?.id === item.id ? { ...this.data.selectedItem, track } : this.data.selectedItem
    this.setData({ polylines: [route.polylineOf(path)], selectedItem })
    if (this.data.activeStopIndex < 0) this.schedulePanelFit()
  },
  selectFootprintStop(event) {
    const item = this.data.selectedItem
    if (!item || item.kind !== 'footprint' || !item.track) return
    const index = Number(event.detail.index)
    if (index < 0) {
      // 总览：保持当前面板比例，把可见地图区域按整条轨迹铺满。
      this.setData({ activeStopIndex: -1, markers: item.track.markers })
      this.schedulePanelFit()
      return
    }
    const points = item.track.points || []
    const checkpoints = item.checkpoints || []
    const stop = points[index] || checkpoints[index]
    if (!stop) return
    const markers = points.map((point, position) => ({
      id: position + 1, latitude: point.latitude, longitude: point.longitude,
      iconPath: position === index ? '/static/map/selected.png' : '/static/map/point.png',
      width: position === index ? 32 : 20, height: position === index ? 38 : 24,
      callout: { content: checkpoints[position]?.name || `打卡点 ${position + 1}`, display: position === index ? 'ALWAYS' : 'BYCLICK', color: '#202020', bgColor: '#ffffff', fontSize: 11, padding: 6, borderRadius: 8 }
    }))
    this.setData({ activeStopIndex: index, markers })
    // 单点内容要能直接看到，面板回到中档后等动画结束再按 17 级居中。
    this.updatePanel(Math.max(this.data.panelHeight, this.targets[1]))
    this.schedulePanelFit()
  },
  // 详情面板高度变化后按新的可见区域重新取景：总览铺满整条轨迹，单点重新居中。
  panelSettled() {
    const item = this.data.selectedItem
    if (this.data.viewMode !== 'detail' || !item || item.kind !== 'footprint' || !item.track) return
    if (this.data.activeStopIndex >= 0) {
      const stop = (item.track.points || [])[this.data.activeStopIndex]
      if (stop) this.centerStop(stop)
      return
    }
    this.fitTrack(item.track.path && item.track.path.length > 1 ? item.track.path : item.track.points)
  },
  // 直接量地图和面板在屏幕上的真实位置，避免面板高度变化（含动画）时取景算错可视区。
  mapArea() {
    if (typeof wx.createSelectorQuery !== 'function') return Promise.resolve(null)
    return new Promise(resolve => {
      const query = wx.createSelectorQuery()
      query.select('#main-map').boundingClientRect()
      query.select('.panel').boundingClientRect()
      query.exec(rects => {
        const mapRect = rects?.[0]
        const panelRect = rects?.[1]
        if (!mapRect || !(mapRect.height > 0)) { resolve(null); return }
        // 取实测值和 data 里更大的那个：宁可上方多留一点，也不让轨迹被面板盖住。
        const measured = panelRect ? Math.max(0, mapRect.bottom - panelRect.top) : 0
        const byData = this.data.panelBottom + this.data.panelHeight
        resolve({ width: mapRect.width, height: mapRect.height, top: TRACK_TOP_PADDING, bottom: Math.max(measured, byData) })
      })
    })
  },
  async centerStop(stop) {
    if (!this.map) return
    const token = this.fitToken = (this.fitToken || 0) + 1
    const area = await this.mapArea()
    if (this.disposed || token !== this.fitToken) return
    // 单点定位固定到约 17 级：用 ±0.001°（约 220m）的包围盒交给 includePoints 取景。
    const scale = 17
    const delta = 0.001
    const top = area?.top || TRACK_TOP_PADDING
    const bottom = area?.bottom !== undefined ? area.bottom : this.data.panelBottom + this.data.panelHeight + 12
    if (area && !(area.height > top + bottom)) return
    this.map.includePoints({
      points: [
        { latitude: stop.latitude - delta, longitude: stop.longitude - delta },
        { latitude: stop.latitude + delta, longitude: stop.longitude + delta }
      ],
      padding: [top, 8, bottom, 8]
    })
    const metersPerPixel = 156543.03392 * Math.cos(stop.latitude * Math.PI / 180) / Math.pow(2, scale)
    const latitude = stop.latitude - ((bottom - top) / 2) * metersPerPixel / EARTH_METERS_PER_DEGREE
    this.settleView(scale, latitude, stop.longitude, token)
  },
  async fitTrack(points) {
    if (!this.map || !points?.length) return
    const token = this.fitToken = (this.fitToken || 0) + 1
    const area = await this.mapArea()
    if (this.disposed || token !== this.fitToken) return
    const top = area?.top || TRACK_TOP_PADDING
    const bottom = area?.bottom !== undefined ? area.bottom : this.data.panelBottom + this.data.panelHeight + 12
    if (area && !(area.height > top + bottom)) return
    const sampled = points.length > 60
      ? points.filter((_, index) => index % Math.ceil(points.length / 60) === 0 || index === points.length - 1)
      : points
    // 居中与缩放交给原生地图按实测的可见区域计算；再手算覆盖一旦面板高度取到旧值就会错位。
    // 也不再把算出来的中心写回 data，避免动画过程中读到的中间值把视野又拉走。
    this.map.includePoints({ points: sampled, padding: [top, 8, bottom, 8] })
  },
  // includePoints 只改原生地图视野，不会更新 data.scale；用户拖动后 props 也没变。
  // 先写入一个肉眼看不出的偏移再写回目标值，确保原生地图一定重新应用整套视野。
  applyView(scale, latitude, longitude) {
    this.setData({ latitude: latitude + 0.000001, longitude, scale: scale + 0.01 }, () => {
      if (this.disposed) return
      this.setData({ latitude, longitude, scale })
    })
  },
  // includePoints 在部分机型上对大 padding 处理不一致；这里读取实际缩放，
  // 若没有达到预期就按计算结果强制修正，保证总览一定铺满可视区域。
  settleView(scale, latitude, longitude, token) {
    if (!this.map?.getScale) return
    const alive = () => !this.disposed && token === this.fitToken && this.data.viewMode === 'detail'
    setTimeout(() => {
      if (!alive()) return
      this.map.getScale({
        success: result => {
          if (!alive()) return
          const actual = result?.scale
          if (Number.isFinite(actual) && Math.abs(actual - scale) < 0.05) this.setData({ latitude, longitude, scale })
          else this.applyView(scale, latitude, longitude)
        },
        fail: () => { if (alive()) this.applyView(scale, latitude, longitude) }
      })
    }, 450)
  },
  returnToBrowse() {
    if (this.data.viewMode === 'person') { const person = this.data.selectedPerson; this.relayout(this.panelStop === undefined ? 0 : this.panelStop, { viewMode: 'browse', peek: false }); this.setData({ selectedPerson: null, selectedId: 0, markers: this.peopleMarkers(this.data.cosplayers, 0), polylines: [] }); return }
    const item = this.data.selectedItem
    if (!item || this.data.viewMode !== 'detail') return
    clearTimeout(this.mapFitTimer)
    this.relayout(this.panelStop === undefined ? 1 : this.panelStop, { viewMode: 'browse', peek: false })
    this.setData({ polylines: [], activeStopIndex: -1 })
    // 足迹详情把地图挪到了轨迹上，返回浏览时还原列表的浏览中心。
    if (item.kind === 'footprint' && item.track) {
      this.setData({ markers: this.data.feedMode === 'people' ? this.peopleMarkers(this.data.cosplayers, 0) : markersFor(this.data.items, item.id) })
      this.scheduleMapFit(this.queryCenter || item)
    }
    this.resetScroll(`point-${item.id}`)
  },
  scheduleMapFit(item) {
    clearTimeout(this.mapFitTimer)
    if (!item || !Number.isFinite(item.latitude) || !Number.isFinite(item.longitude)) return
    this.mapFitTimer = setTimeout(() => {
      if (this.disposed || !this.map || this.data.dragging || this.data.searchFocused) return
      recenterAvatar(this, 'scale', () => item)
    }, 260)
  },
  locate() {
    this.clearShoutEffect()
    clearTimeout(this.mapFitTimer)
    clearTimeout(this.panelFitTimer)
    this.fitToken = (this.fitToken || 0) + 1
    if (this.data.feedMode === 'posts') { this.locateDevice(true); return }
    recenterAvatar(this, 'scale', ownAvatar.position, () => wx.showToast({ title: '暂时无法回中，请重试', icon: 'none' }))
  },
  locateDevice(showError) {
    ownAvatar.locateDevice(this, 'scale', {
      current: () => this.data.feedMode === 'posts' && this.data.viewMode === 'browse',
      showError
    })
  },
  mapFailed() { this.clearShoutEffect(); this.setData({ mapError: true }) },
  mapUpdated() { if (this.data.mapError) this.setData({ mapError: false }) },
  retryMap() { this.setData({ mapError: false, mapVisible: false }, () => { if (!this.disposed) this.setData({ mapVisible: true }, () => { this.map = wx.createMapContext('main-map', this); this.scheduleMapFit(this.data.selectedItem) }) }) },
  assignMarkers(items) {
    this.markerIds = this.markerIds || new Map()
    this.nextMarker = this.nextMarker || 1
    return items.map(item => { if (!this.markerIds.has(item.id)) this.markerIds.set(item.id, this.nextMarker++); return { ...api.decorate(item), markerId: this.markerIds.get(item.id) } })
  },
  async fetchFeed(append = false) {
    if (append && (this.data.loading || !this.data.cursor)) return
    const version = this.feedVersion = (this.feedVersion || 0) + 1
    this.setData({ loading: true, dataError: '' })
    try {
      const result = await api.request('feed', { kind: 'post', query: this.data.query, category: this.data.activeCategory, center: this.queryCenter || { latitude: this.data.latitude, longitude: this.data.longitude }, cursor: append ? this.data.cursor : undefined })
      if (this.disposed || version !== this.feedVersion) return
      const combined = append ? this.data.items.concat(result.items) : result.items
      const items = this.assignMarkers([...new Map(combined.map(row => [row.id, row])).values()])
      this.posts = items
      const selectedItem = items.find(row => row.id === this.data.selectedId) || null
      if (this.data.feedMode !== 'posts') { this.setData({ items, cursor: result.cursor }); return }
      this.setData({ items, cursor: result.cursor, selectedItem, selectedId: selectedItem?.id || 0, viewMode: selectedItem ? this.data.viewMode : 'browse', markers: markersFor(items, selectedItem?.id || 0), areaDirty: false })
      if (!append) { this.resetScroll(); this.scheduleMapFit() }
      this.loadFeedTracks(version)
    } catch (error) { if (!this.disposed && version === this.feedVersion) this.setData({ dataError: error.message }) }
    finally { if (!this.disposed && version === this.feedVersion) this.setData({ loading: false }) }
  },
  reload() { if (this.data.feedMode === 'people') this.loadPeople(); else this.fetchFeed() },
  async loadFeedTracks(version) {
    if (!this.data.items.some(item => item.kind === 'footprint')) return
    const items = await api.withTracks(this.data.items)
    if (this.disposed || version !== this.feedVersion) return
    this.posts = items
    this.setData({ items, selectedItem: items.find(row => row.id === this.data.selectedId) || this.data.selectedItem })
  },
  loadMore() { if (this.data.feedMode === 'posts') this.fetchFeed(true) },
  changeMapTilt,
  acceptMapAvatarArt: ownAvatar.acceptMapAvatarArt,
  refreshMapAvatar() {
    if (this.data.shoutOpen) this.resetCombo()
    ownAvatar.render(this, this.walkPose)
  },
  toggleMapTilt,
  regionChanged(event) {
    syncMapTilt.call(this, event)
    const cause = event.detail?.causedBy || event.causedBy
    const phase = event.detail?.type || event.type
    if (['gesture', 'drag', 'scale'].includes(cause)) this.mapGestureMoved = true
    if (phase === 'begin') this.clearShoutEffect()
    if (phase === 'end' && this.data.shoutOpen) this.projectCombo()
    if (api.config.demoMode || (event.type !== 'end' && event.detail?.type !== 'end') || (event.causedBy !== 'gesture' && event.detail?.causedBy !== 'gesture')) return
    this.map?.getCenterLocation({ success: center => { this.queryCenter = { latitude: center.latitude, longitude: center.longitude }; if (!this.disposed) this.setData({ areaDirty: true }) } })
  },
  detailChanged(event) {
    const value = event.detail
    const items = this.data.items.map(row => row.id === value.id ? { ...row, ...value, markerId: row.markerId } : row)
    const selectedItem = items.find(row => row.id === this.data.selectedId)
    const footprint = selectedItem?.kind === 'footprint' && selectedItem.track ? selectedItem.track : null
    const markers = footprint ? (this.data.activeStopIndex >= 0 ? this.data.markers : footprint.markers) : markersFor(items, this.data.selectedId)
    this.setData({ items, selectedItem, markers, polylines: footprint ? this.data.polylines : [] })
  },
  detailRemoved() {
    const items = this.data.items.filter(row => row.id !== this.data.selectedId)
    this.relayout(1, { items, viewMode: 'browse', selectedItem: null, selectedId: 0, markers: markersFor(items, 0), polylines: [], activeStopIndex: -1 })
  },
  async openShared(id) {
    const version = this.feedVersion = (this.feedVersion || 0) + 1
    this.setData({ loading: true, dataError: '' })
    try {
      const item = await api.request('content.get', { id })
      if (this.disposed || version !== this.feedVersion) return
      const items = this.assignMarkers([item])
      this.setData({ feedMode: 'posts', items, loading: false, dataError: '', markers: markersFor(items, 0) })
      this.selectPoint(item.id)
    } catch (error) { if (!this.disposed && version === this.feedVersion) this.setData({ dataError: error.message, loading: false }) }
  },
  onShareAppMessage() { return { title: this.data.selectedItem?.title || '看看附近的新鲜事', path: this.data.selectedItem ? `/pages/index/index?post=${encodeURIComponent(this.data.selectedId)}` : '/pages/index/index' } }
})

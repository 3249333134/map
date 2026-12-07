const { stops, clamp, snap, isCollapsed, LAYOUT } = require('./panel')
const { syncTabBar } = require('./navigation')

// 足迹详情收起面板时保留的高度：拖拽条 + 返回按钮 + 打卡点横条。
// 其余屏幕都留给地图，总览时整条轨迹才能真正铺满可见区域。
const DETAIL_PEEK = 160

module.exports = {
  measure() {
    const info = wx.getWindowInfo()
    this.windowHeight = info.windowHeight
    this.windowWidth = info.windowWidth
    const safeBottom = Math.max(0, info.screenHeight - (info.safeArea ? info.safeArea.bottom : info.screenHeight))
    const bottomBarHeight = LAYOUT.footer + safeBottom
    const capsule = typeof wx.getMenuButtonBoundingClientRect === 'function' ? wx.getMenuButtonBoundingClientRect() : null
    this.drag = null
    this.relayout(this.panelStop === undefined ? 1 : this.panelStop, { safeBottom, bottomBarHeight, topInset: (capsule && capsule.bottom ? capsule.bottom : (info.statusBarHeight || 0) + 44) + 12 })
  },
  relayout(stop, patch = {}) {
    const { peek, ...rest } = patch
    const state = { ...this.data, ...rest }
    const panelBottom = state.keyboardHeight || state.bottomBarHeight
    const base = stops(this.windowHeight - panelBottom)
    const detail = state.viewMode !== 'browse'
    // 足迹详情允许面板收到最小档；普通详情/个人页仍保证正文可读。
    if (peek !== undefined) this.detailPeeked = detail && !!peek
    this.targets = detail && this.detailPeeked ? [Math.min(DETAIL_PEEK, base[1]), base[1], base[2]] : base
    const maxHeight = this.targets[this.targets.length - 1]
    const minHeight = detail && !this.detailPeeked ? this.targets[1] : this.targets[0]
    const height = state.viewMode === 'browse'
      ? this.targets[stop]
      : peek === true
        ? this.targets[0]
        : clamp(state.panelHeight, minHeight, maxHeight)
    this.updatePanel(height, { ...rest, panelBottom })
  },
  updatePanel(height, patch = {}) {
    const dragging = !!patch.dragging
    const changed = height !== this.data.panelHeight
    const collapsed = isCollapsed(height, this.targets[0], this.data.collapsed, dragging)
    const nextMode = patch.viewMode || this.data.viewMode
    // 详情里把面板收到最小档不能覆盖列表记住的档位，否则返回浏览会被一起收起。
    if (!dragging && this.data.viewMode === 'browse' && nextMode === 'browse') {
      const index = this.targets.indexOf(snap(height, 0, this.targets))
      if (index >= 0) this.panelStop = index
    }
    this.setData({ ...patch, panelHeight: height, collapsed, dragging, panelExpanded: height >= this.targets[this.targets.length - 1] })
    if (changed && !dragging) this.schedulePanelFit()
    if (patch.safeBottom !== undefined || patch.keyboardHeight !== undefined) {
      syncTabBar(this, this.panelTab || 'home', { inset: this.data.safeBottom, visible: !this.data.keyboardHeight })
    }
  },
  // 面板高度变化有 240ms 动画，等它稳定后再让页面按真实可见区域重新取景。
  schedulePanelFit() {
    clearTimeout(this.panelFitTimer)
    this.panelFitTimer = setTimeout(() => {
      if (this.disposed || this.data.dragging) return
      if (typeof this.panelSettled === 'function') this.panelSettled()
    }, 280)
  },
  panelMin() {
    return this.data.viewMode === 'browse' || this.detailPeeked ? this.targets[0] : this.targets[1]
  },
  dragStart(event) {
    if (this.data.searchFocused) { this.finishSearch(); wx.hideKeyboard({}); return }
    clearTimeout(this.mapFitTimer)
    const touch = event.touches[0]
    if (!touch) return
    this.drag = { y: touch.clientY, height: this.data.panelHeight, lastY: touch.clientY, lastTime: Date.now(), velocity: 0, distance: 0 }
    this.updatePanel(this.data.panelHeight, { dragging: true })
  },
  dragMove(event) {
    if (!this.drag || !event.touches.length) return
    const y = event.touches[0].clientY
    const now = Date.now()
    const elapsed = now - this.drag.lastTime
    if (elapsed > 0 && y !== this.drag.lastY) this.drag.velocity = (this.drag.lastY - y) / elapsed
    this.drag.distance = Math.max(this.drag.distance, Math.abs(this.drag.y - y))
    this.drag.lastY = y
    this.drag.lastTime = now
    const height = Math.round(clamp(this.drag.height + this.drag.y - y, this.panelMin(), this.targets[this.targets.length - 1]))
    if (height !== this.data.panelHeight) this.updatePanel(height, { dragging: true })
  },
  dragEnd() {
    this.settleDrag(false)
  },
  dragCancel() {
    this.settleDrag(true)
  },
  settleDrag(cancelled) {
    if (!this.drag) return
    const moved = this.drag.distance >= 8
    const velocity = cancelled || !moved || Date.now() - this.drag.lastTime > 100 ? 0 : this.drag.velocity
    const snapHeight = snap(this.data.panelHeight, velocity, this.targets, cancelled ? undefined : this.drag.height)
    const height = Math.max(snapHeight, this.panelMin())
    if (moved) this.ignoreTapUntil = Date.now() + 180
    this.drag = null
    this.updatePanel(height)
    // 拖动过程中高度已经先写进 data，松手时 updatePanel 会认为“没变”而不触发取景，这里显式补一次。
    if (moved) this.schedulePanelFit()
  },
  cyclePanel() { this.togglePanel(true) },
  togglePanel(cycle = false) {
    if (this.data.viewMode !== 'browse') return
    if (Date.now() < (this.ignoreTapUntil || 0)) return
    if (this.data.searchFocused) { this.finishSearch({ adjustMap: false }); wx.hideKeyboard({}) }
    clearTimeout(this.mapFitTimer)
    const current = this.targets.indexOf(snap(this.data.panelHeight, 0, this.targets))
    this.updatePanel(cycle === true ? this.targets[(current + 1) % this.targets.length] : this.data.collapsed ? this.targets[1] : this.targets[0])
  },
}

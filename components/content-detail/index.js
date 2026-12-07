const api = require('../../utils/api')
const EARTH_RADIUS = 6371000

function distanceMeters(from, to) {
  const rad = value => value * Math.PI / 180
  const dLat = rad(to.latitude - from.latitude)
  const dLon = rad(to.longitude - from.longitude)
  const h = Math.pow(Math.sin(dLat / 2), 2) + Math.cos(rad(from.latitude)) * Math.cos(rad(to.latitude)) * Math.pow(Math.sin(dLon / 2), 2)
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)))
}

function formatDistance(meters) {
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`
}

Component({
  properties: { item: Object },
  data: { comments: [], cursor: null, busy: false, comment: '', commentError: '', commentsLoading: false, footprint: null, activeStopIndex: -1, activeStop: null },
  observers: {
    'item.id,item.status': function(id) { if (id) { this.commentRequest = null; this.setData({ comments: [], cursor: null, comment: '', commentError: '' }); if (!api.config.demoMode && this.data.item.status === 'published') this.loadComments() } this.buildFootprint() },
    'item.kind,item.checkpoints,item.track': function() { this.buildFootprint() }
  },
  lifetimes: { detached() { this.disposed = true } },
  methods: {
    buildFootprint() {
      const item = this.data.item
      if (!item || item.kind !== 'footprint') { if (this.data.footprint) this.setData({ footprint: null, activeStopIndex: -1, activeStop: null }); return }
      const source = Array.isArray(item.checkpoints) && item.checkpoints.length
        ? item.checkpoints
        : [{ name: item.place, latitude: item.latitude, longitude: item.longitude }]
      const points = source.filter(point => Number.isFinite(point.latitude) && Number.isFinite(point.longitude))
      if (!points.length) { this.setData({ footprint: null, activeStopIndex: -1, activeStop: null }); return }
      let cumulative = 0
      const snapped = Array.isArray(item.track?.points) && item.track.points.length === points.length ? item.track.points : null
      const coordinates = points.map((point, index) => snapped ? snapped[index] : point)
      const stops = points.map((point, index) => {
        if (index) cumulative += distanceMeters(coordinates[index - 1], coordinates[index])
        return {
          name: point.name || item.place,
          latitude: coordinates[index].latitude,
          longitude: coordinates[index].longitude,
          text: point.text || '',
          image: point.image || '',
          distanceText: formatDistance(cumulative)
        }
      })
      const changed = this.footprintItemId !== item.id
      this.footprintItemId = item.id
      const activeStopIndex = changed ? -1 : Math.min(this.data.activeStopIndex, stops.length - 1)
      this.setData({
        footprint: { stops, distanceText: formatDistance(cumulative) },
        activeStopIndex,
        activeStop: activeStopIndex >= 0 ? stops[activeStopIndex] : null
      })
    },
    tapStop(event) { this.selectStop(Number(event.currentTarget.dataset.index)) },
    selectStop(index) {
      const stops = this.data.footprint?.stops || []
      const target = index >= 0 ? stops[index] : null
      if (index >= 0 && !target) return
      this.setData({ activeStopIndex: target ? index : -1, activeStop: target || null })
      this.triggerEvent('stopselect', { index: target ? index : -1, stop: target || null })
    },
    backToOverview() { this.selectStop(-1) },
    previewStop(event) { const url = event.currentTarget.dataset.url; if (url) wx.previewImage({ current: url, urls: [url] }) },
    input(event) { this.commentRequest = null; this.setData({ comment: event.detail.value }) },
    preview(event) { wx.previewImage({ current: event.currentTarget.dataset.url, urls: this.data.item.images }) },
    republish() { const item = this.data.item; wx.setStorageSync('map-social-text-draft-v1', { kind: item.kind, title: item.title, text: item.text, category: item.category, location: { latitude: item.latitude, longitude: item.longitude, place: item.place }, checkpoints: item.checkpoints || [], requestId: api.requestId() }); wx.navigateTo({ url: '/pages/publish/index' }) },
    async loadComments(event) {
      const more = event?.currentTarget?.dataset?.more
      const id = this.data.item.id
      this.setData({ commentsLoading: true, commentError: '' })
      try {
        const response = await api.request('comments.list', { id, cursor: more ? this.data.cursor : undefined })
        if (!this.disposed && this.data.item.id === id) this.setData({ comments: more ? this.data.comments.concat(response.items) : response.items, cursor: response.cursor })
      } catch (error) { if (!this.disposed && this.data.item.id === id) this.setData({ commentError: error.message }) }
      finally { if (!this.disposed && this.data.item.id === id) this.setData({ commentsLoading: false }) }
    },
    async action(event) {
      if (this.data.busy) return
      const action = event.currentTarget.dataset.action
      const item = this.data.item
      this.setData({ busy: true })
      try {
        await api.ensureProfile()
        if (this.disposed || this.data.item.id !== item.id) return
        if (action === 'comment.create' && !this.data.comment.trim()) throw new Error('请输入评论')
        if (['content.remove', 'activity.cancel', 'report.create'].includes(action)) {
          const response = await wx.showModal({ title: action === 'report.create' ? '举报内容' : '确认操作', content: action === 'content.remove' ? '删除后其他用户将无法查看此动态。' : action === 'activity.cancel' ? '取消后将通知报名者，活动不能再报名。' : '确认举报此内容？管理员会核查处理。' })
          if (!response.confirm) return
        }
        this.commentRequest = this.commentRequest || api.requestId()
        await api.request(action, { id: item.id, active: action === 'like.set' ? !item.liked : action === 'favorite.set' ? !item.saved : !item.joined, text: this.data.comment, requestId: this.commentRequest, reason: '用户举报：疑似不当或虚假内容' })
        if (this.disposed || this.data.item.id !== item.id) return
        if (action === 'comment.create') { this.setData({ comment: '' }); this.commentRequest = null; this.loadComments() }
        if (action === 'content.remove') this.triggerEvent('removed')
        else { const updated = api.decorate(await api.request('content.get', { id: item.id })); this.triggerEvent('changed', updated) }
        if (action === 'report.create') wx.showToast({ title: '已提交举报', icon: 'success' })
      } catch (error) { api.toast(error) }
      finally { if (!this.disposed) this.setData({ busy: false }) }
    }
  }
})

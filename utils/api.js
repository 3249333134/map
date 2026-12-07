const config = require('../config/cloud')
const { navigate } = require('./navigation')
const route = require('./route')
const demo = require('./demo-store')
function error(code, message) { return Object.assign(new Error(message), { code }) }
async function request(action, input = {}) {
  if (config.demoMode) return demo.request(action, input)
  if (!config.envId) throw error('CLOUD_NOT_CONFIGURED', '尚未配置云环境，请先完成部署后重试')
  if (!wx.cloud) throw error('CLOUD_UNAVAILABLE', '当前微信版本不支持云开发，请升级后重试')
  let response
  try { response = await wx.cloud.callFunction({ name: 'api', data: { action, input } }) }
  catch (_) { throw error('NETWORK', '连接云服务失败，请检查网络或云函数部署后重试') }
  if (!response.result?.ok) throw error(response.result?.code || 'SERVER_ERROR', response.result?.message || '服务暂不可用')
  return response.result.data
}
function toast(error) { wx.showToast({ title: error.message || '操作失败，请重试', icon: 'none', duration: 2500 }) }
async function ensureProfile() {
  const profile = await request('user.me')
  if (profile && !profile.blocked) return profile
  const result = await wx.showModal({ title: '设置昵称', content: '设置昵称后即可发布、互动和报名，不需要手机号。', confirmText: '去设置' })
  if (result.confirm) navigate('profile', { setup: true })
  throw error('PROFILE', profile?.blocked ? '账号暂不能操作' : '请先设置昵称')
}
function requestId() { return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}` }
const AVATAR_FALLBACKS = ['mika', 'sora', 'rin', 'luna', 'yuki', 'kira']
function authorAvatar(author) {
  if (author?.avatarUrl) return author.avatarUrl
  const seed = String(author?.id || author?.nickname || '')
  let hash = 0
  for (let index = 0; index < seed.length; index += 1) hash = (hash * 31 + seed.charCodeAt(index)) % 997
  return `/static/avatars/${AVATAR_FALLBACKS[hash % AVATAR_FALLBACKS.length]}.png`
}
function trackMarkers(points) {
  return points.map((point, index) => ({
    id: index + 1, latitude: point.latitude, longitude: point.longitude,
    iconPath: index === 0 ? '/static/map/selected.png' : '/static/map/point.png',
    width: index === 0 ? 28 : 20, height: index === 0 ? 34 : 24,
    callout: index === 0 ? { content: '起点', display: 'ALWAYS', color: '#202020', bgColor: '#ffffff', fontSize: 10, padding: 5, borderRadius: 8 } : undefined
  }))
}
function trackOf(item) {
  if (item?.kind !== 'footprint') return null
  const stops = (Array.isArray(item.checkpoints) ? item.checkpoints : [])
    .filter(point => Number.isFinite(point?.latitude) && Number.isFinite(point?.longitude))
  if (!stops.length) return null
  const points = stops.map(point => ({ latitude: point.latitude, longitude: point.longitude }))
  return {
    points,
    markers: trackMarkers(points),
    polyline: points.length > 1 ? [{ points, color: '#3fae6a', width: 4, arrowLine: true }] : []
  }
}
function decorate(item) {
  return { ...item, track: trackOf(item), authorAvatar: authorAvatar(item.author), statusText: ({ pending: '审核中', review: '待复核', review_error: '审核服务异常，可重试', rejected: '未通过审核', deleted: '已删除', published: '已公开' })[item.status] || '', timeText: item.startAt ? `${new Date(item.startAt).toLocaleString()} — ${new Date(item.endAt).toLocaleString()}` : '', activityClosed: !!item.cancelled || item.startAt <= Date.now() || item.joinedCount >= item.capacity }
}
async function withTracks(items) {
  const list = Array.isArray(items) ? items : []
  if (!list.some(item => item?.kind === 'footprint' && item.track?.points?.length > 1)) return list
  return Promise.all(list.map(async item => {
    if (item?.kind !== 'footprint' || !item.track?.points?.length) return item
    const { path, stops } = await route.walkingTrack(item.track.points)
    if (path.length < 2) return item
    const points = stops.length === item.track.points.length ? stops : item.track.points
    return { ...item, track: { ...item.track, path, points, markers: trackMarkers(points), polyline: [route.polylineOf(path)] } }
  }))
}
module.exports = { request, toast, ensureProfile, requestId, decorate, withTracks, trackMarkers, config }

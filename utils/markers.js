function markersFor(items, selectedId) {
  return items.map(item => {
    const selected = item.id === selectedId
    return {
      id: item.markerId || item.id, latitude: item.latitude, longitude: item.longitude,
      iconPath: selected ? '/static/map/selected.png' : '/static/map/point.png',
      width: selected ? 32 : 24, height: selected ? 40 : 30,
      anchor: { x: 0.5, y: 1 }, zIndex: selected ? 10 : 1,
      callout: { content: item.title, display: selected ? 'ALWAYS' : 'BYCLICK', color: '#202020', bgColor: '#ffffff', fontSize: 12, padding: 8, borderRadius: 8 }
    }
  })
}
const avatarKeys = ['mika', 'sora', 'rin', 'luna', 'yuki', 'kira']
const AVATAR_POSE = { standing: 0, walkA: 1, walkB: 2, wave: 3 }
function cosplayerMarkersFor(items, selectedId, poseFor = () => AVATAR_POSE.standing) {
  return items.map((item, index) => {
    const selected = item.id === selectedId
    const key = avatarKeys.includes(item.avatar?.avatarKey) ? item.avatar.avatarKey : avatarKeys[index % avatarKeys.length]
    const pose = poseFor(item)
    const customUrl = item.avatar?.avatarUrl
    const customFrames = item.avatarFramePaths?.length > 1 || item.avatar?.avatarFrameUrls?.some(Boolean)
    const hasCustomAvatar = customFrames || (customUrl && customUrl !== `/static/avatars/${key}.png`)
    const builtInFrame = pose === AVATAR_POSE.walkA ? 1 : 0
    const iconPath = (hasCustomAvatar && (
      item.avatarFramePaths?.[pose] || item.avatarFramePaths?.[0] || item.avatarPath || customUrl
    )) || `/static/chibi/${key}-${builtInFrame}.png`
    const shout = typeof item.shout === 'string' ? item.shout.trim() : ''
    const calloutContent = item.isMine ? shout : item.avatar?.nickname || '附近的 Cos'
    const marker = {
      id: item.markerId || index + 1, latitude: item.latitude, longitude: item.longitude,
      iconPath, width: selected ? 48 : 42, height: selected ? 58 : 52,
      anchor: { x: 0.5, y: 0.5 }, zIndex: item.isMine ? 1000 : selected ? 10 : 2
    }
    // 自己的头像只在发布过喊话时显示头顶气泡，内容就是最新喊话。
    if (calloutContent) {
      marker.callout = { content: calloutContent, display: selected || item.isMine ? 'ALWAYS' : 'BYCLICK', color: '#202020', bgColor: '#ffffff', fontSize: 12, padding: 8, borderRadius: 12 }
    }
    return marker
  }).sort((a, b) => a.zIndex - b.zIndex)
}
module.exports = { markersFor, cosplayerMarkersFor, AVATAR_POSE }

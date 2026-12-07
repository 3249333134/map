const api = require('./api')
const avatarCache = require('./avatar-cache')
const library = require('./avatar-library')
const { cosplayerMarkersFor } = require('./markers')
const { recenterAvatar } = require('./map-view')
const { viewKey, builtInFrame, movementFacing } = require('./avatar-map-views')
const { FEET, HEIGHT, WIDTH } = require('./map-voxel-sprite')

const OWN_MARKER_ID = 900000000

function pointOf(value) {
  if (Number.isFinite(value?.latitude) && Number.isFinite(value?.longitude)
    && Math.abs(value.latitude) <= 90 && Math.abs(value.longitude) <= 180) {
    return { latitude: value.latitude, longitude: value.longitude }
  }
  return null
}

function session() {
  const data = getApp().globalData
  return data.ownMapAvatar || (data.ownMapAvatar = {})
}

function activePresence(presence) {
  return presence?.active && presence.expiresAt > Date.now() && pointOf(presence) ? presence : null
}

function position(state = session()) {
  const active = activePresence(state.presence)
  return active ? state.walkPoint || pointOf(active) : state.previewPoint
}

function animated(paths) {
  return paths?.some(path => path && path !== paths[0]) && !!paths[0]
}

function markerFor(state, point, pose, shout, sprite, artPath, geometry) {
  const avatar = state.frames ? state.profile : { avatarKey: state.profile?.avatarKey }
  const marker = cosplayerMarkersFor([{
    ...point, markerId: OWN_MARKER_ID, isMine: true, avatar, avatarFramePaths: state.frames, shout
  }], null, () => pose)[0]
  if (sprite) marker.iconPath = sprite
  const styled = !!sprite && sprite === artPath
  let anchorY = 1
  if (styled) {
    marker.height = geometry ? 100 : 56
    marker.width = geometry ? Math.round(marker.height * WIDTH / HEIGHT) : 48
    anchorY = geometry ? FEET / HEIGHT : 106 / 112
  }
  return { ...marker, flat: false, anchor: { x: .5, y: anchorY } }
}

function render(page, pose) {
  if (page.disposed) return null
  const state = session()
  const point = position(state)
  const active = activePresence(state.presence)
  if (active) page.privateShout = ''
  const shout = active?.shout || page.privateShout
  const effectMode = page.data.shoutEffect?.mode
  const custom = !!state.localPortrait || library.isCustomAvatar(state.profile)
  const referencePortrait = state.referenceViews ? state.mapViews[viewKey('idle', 'high', 'front')][0] : ''
  const source = referencePortrait ? '' : state.localPortrait || (custom ? state.frames?.find(Boolean) : '') || ''
  const modelPath = state.modelPath || ''
  const candidates = modelPath ? state.modelArt : page.mapAvatarArt
  const matchingArt = candidates?.source === source && candidates.modelPath === modelPath ? candidates : null
  const portrait = state.avatarImage2d || referencePortrait || matchingArt?.portrait || (modelPath ? '' : source)
  const patch = {}
  if (source !== page.data.ownMapPortrait) patch.ownMapPortrait = source
  if (modelPath !== (page.data.ownMapModelPath || '')) patch.ownMapModelPath = modelPath
  const modelReady = !!matchingArt?.highFive
  if (modelReady !== !!page.data.ownMapModelReady) patch.ownMapModelReady = modelReady
  if (portrait !== page.data.ownMapHead) patch.ownMapHead = portrait
  const markerForAction = (location, action, facing, frame, currentPose, currentShout) => {
    if (referencePortrait) {
      const sprites = state.mapViews[viewKey(action, 'high', facing)]
      const sprite = sprites?.[frame % sprites.length] || referencePortrait
      const marker = markerFor(state, location, currentPose, currentShout, sprite)
      return { ...marker, width: 64, height: 76, anchor: { x: .5, y: 200 / 208 } }
    }
    const art = matchingArt
    const frames = art?.frames?.[action]
    const artFrames = art?.geometry ? frames?.[facing] || frames?.front : frames
    const cycle = art?.geometry && action === 'walk' ? page.walkCycleFrame ?? frame : frame
    const artPath = artFrames?.length ? artFrames[cycle % artFrames.length] : action === 'idle' ? art?.path : undefined
    if (modelPath) {
      const modelFrame = artPath || matchingArt?.portrait
      return modelFrame ? markerFor(state, location, currentPose, currentShout, modelFrame, modelFrame, true) : null
    }
    const key = viewKey(action, 'low', facing)
    const mapFrames = state.mapViews?.[key] || state.mapViews?.[viewKey(action, 'high', facing)]
    const view = custom
      ? (action === 'idle' || animated(mapFrames)) && mapFrames?.[frame]
      : builtInFrame(state.profile?.avatarKey, key, frame)
    const savedFrames = state.actions?.[action]
    const savedFrame = (action === 'idle' || animated(savedFrames)) && savedFrames?.[frame]
    const sprite = (art?.geometry && artPath) || view || savedFrame || artPath || state.baseImage
    return markerFor(state, location, currentPose, currentShout, sprite, artPath, art?.geometry)
  }
  if (point) {
    const walking = page.isWalking && Number.isInteger(page.walkFrame)
    const marker = markerForAction(point, walking ? 'walk' : 'idle', state.facing || 'front',
      walking ? page.walkFrame : page.idleFrame || 0, pose, effectMode === 'people' ? '' : shout)
    if (JSON.stringify(marker) !== JSON.stringify(page.data.ownMapMarker)) patch.ownMapMarker = marker
  }
  if (page.devicePosition) {
    const marker = markerForAction(page.devicePosition, 'idle', 'front', page.idleFrame || 0, undefined,
      page.panelTab === 'service' || effectMode === 'posts' ? '' : shout)
    if (JSON.stringify(marker) !== JSON.stringify(page.data.deviceMapMarker)) patch.deviceMapMarker = marker
  }
  if (Object.keys(patch).length) page.setData(patch)
  return point
}

function locateDevice(page, scaleKey, { current, center = true, showError = false }) {
  if (typeof wx.getLocation !== 'function') return
  if (page.locationRequest) {
    page.locationRequest.center ||= center
    page.locationRequest.showError ||= showError
    return
  }
  const request = page.locationRequest = { center, showError }
  const visible = () => !page.disposed && current()
  const finish = () => {
    if (page.locationRequest !== request) return false
    page.locationRequest = null
    return visible()
  }
  wx.getLocation({
    type: 'gcj02',
    success: location => {
      if (!finish()) return
      page.devicePosition = pointOf(location)
      if (!page.devicePosition) { page.setData({ deviceMapMarker: null }); return }
      render(page, page.walkPose)
      if (!request.center) return
      recenterAvatar(page, scaleKey, () => visible() ? page.devicePosition : null, () => {
        if (visible() && request.showError) wx.showToast({ title: '暂时无法回中，请重试', icon: 'none' })
      })
    },
    fail: error => {
      if (!finish()) return
      page.devicePosition = null
      page.setData({ deviceMapMarker: null })
      if (request.showError) {
        const denied = /auth|permission|deny/i.test(error?.errMsg || '')
        wx.showToast({ title: denied ? '请在小程序设置中开启定位' : '暂时无法获取当前位置', icon: 'none' })
      }
    }
  })
}

function update(page, presence, profile) {
  const state = session()
  state.previewPoint ||= pointOf(presence) || page.avatarFallback
  state.presence = presence
  state.walkPoint = null
  state.walkOwner = null
  if (profile !== undefined) state.profile = profile
  refreshLocalEntry(state)
  const avatar = state.profile
  const avatarKey = JSON.stringify([avatar?.id, avatar?.avatarVersion, avatar?.avatarUrl, avatar?.avatarFrameUrls])
  if (state.avatarKey !== avatarKey) {
    state.avatarKey = avatarKey
    state.frames = null
  }
  const point = render(page)
  if (avatar && !state.modelPath) avatarCache.loadAll([{ id: avatar.id || 'self', avatar }], (_, paths) => {
    if (state.avatarKey !== avatarKey) return
    state.frames = paths
    render(page, page.walkPose)
  })
  return point
}

function refreshLocalEntry(state) {
  const entry = library.mapEntry(state.profile)
  state.actions = entry?.actions
  state.mapViews = entry?.mapViews
  state.referenceViews = entry?.referenceViews
  state.avatarImage2d = entry?.modelEngine === 'blender' ? entry.baseImage2d || entry.baseImage || entry.frames?.[0] : ''
  state.baseImage = entry?.baseImage || entry?.frames?.[0]
  state.localPortrait = state.baseImage
  const modelPath = entry?.referenceViews ? undefined : entry?.modelPath
  if (state.modelPath !== modelPath) {
    state.modelArt = null
    state.modelPath = modelPath
  }
}

async function load(page) {
  const state = session()
  refreshLocalEntry(state)
  render(page, page.walkPose)
  const revision = state.revision
  const version = page.avatarRequest = (page.avatarRequest || 0) + 1
  const [presence, profile] = api.config.demoMode || api.config.envId
    ? await Promise.allSettled([api.request('presence.me'), api.request('user.me')])
    : []
  if (page.disposed || version !== page.avatarRequest) return null
  if (state.revision === revision && !state.walkOwner?.isWalking) {
    const visiblePresence = presence?.status === 'fulfilled' ? presence.value : state.presence
    const visibleProfile = profile?.status === 'fulfilled' ? profile.value : state.profile
    update(page, visiblePresence, visibleProfile)
  } else render(page, page.walkPose)
  return { presence: activePresence(state.presence), profile: state.profile || null }
}

function setPresence(page, presence, profile) {
  const state = session()
  state.revision = (state.revision || 0) + 1
  update(page, presence, profile)
}

function walk(page, point, pose) {
  const state = session()
  state.revision = (state.revision || 0) + 1
  if (activePresence(state.presence)) state.walkPoint = point
  else state.previewPoint = point
  state.walkOwner = page
  render(page, pose)
}

function actionFrames(action) {
  const state = session()
  if (state.referenceViews) {
    return state.mapViews[viewKey(action, 'high', 'front')]
  }
  if (!state.modelPath) return state.actions?.[action]
  if (action === 'highFive' && state.modelArt?.highFive) return state.modelArt.highFive
  return state.modelArt?.frames?.[action]?.front
}
function advanceIdle(page) {
  if (page.disposed || !(page.data.ownMapMarker || page.data.deviceMapMarker)) return
  page.idleFrame = ((page.idleFrame || 0) + 1) % 4
  render(page)
}
function faceMovement(from, to) {
  const facing = movementFacing(from, to)
  if (facing) session().facing = facing
}
function acceptMapAvatarArt(event) {
  const { source, modelPath = '', path, geometry, frames, highFive, failed } = event.detail
  if (this.disposed || source !== this.data.ownMapPortrait || modelPath !== (this.data.ownMapModelPath || '')) return
  if (modelPath) {
    const state = session()
    if (state.modelPath !== modelPath) return
    if (failed) {
      if (!state.modelArt?.portrait && this.modelErrorPath !== modelPath) {
        this.modelErrorPath = modelPath
        wx.showToast?.({ title: '当前 3D 形象无法读取，请重新打开形象预览', icon: 'none' })
      }
      return
    }
    if (!geometry || !path) return
    const art = state.modelArt ||= { source, modelPath, portrait: path, geometry: true }
    if (highFive) art.highFive = highFive
    const previous = art.frames
    if (frames) art.frames = {
      idle: { ...previous?.idle, ...frames.idle },
      walk: { ...previous?.walk, ...frames.walk }
    }
  } else {
    this.mapAvatarArt = { ...event.detail, modelPath, portrait: path }
  }
  render(this, this.walkPose)
}

module.exports = { OWN_MARKER_ID, load, locateDevice, position, render, setPresence, walk, actionFrames, faceMovement, advanceIdle, acceptMapAvatarArt }

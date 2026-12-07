const STREET_SCALE = 18
const MAP_TILT_SETTINGS = { skew: 0, enableOverlooking: true, enable3D: true, enableRotate: false, enableBuilding: true }

function avatarView(point, panel, windowHeight, scale) {
  const covered = Math.min(windowHeight, panel.panelBottom + panel.panelHeight)
  const radians = Math.max(-85.05112878, Math.min(85.05112878, point.latitude)) * Math.PI / 180
  const worldPixels = 256 * 2 ** scale
  const mercator = Math.asinh(Math.tan(radians)) - covered / worldPixels * Math.PI
  return { latitude: Math.atan(Math.sinh(mercator)) * 180 / Math.PI, longitude: point.longitude }
}

function applyAvatarView(page, point, scaleKey, scale, current = () => !page.disposed) {
  const center = avatarView(point, page.data, page.windowHeight, scale)
  const patch = { ...center, [scaleKey]: scale }
  if (center.latitude === page.data.latitude && center.longitude === page.data.longitude) {
    // The native map may have moved while the bound coordinates stayed the same.
    page.setData({ ...patch, latitude: center.latitude + 0.000001 }, () => {
      if (current()) page.setData(patch)
    })
  } else page.setData(patch)
}

function recenterAvatar(page, scaleKey, getPoint, retry = () => {}) {
  const version = page.recenterVersion = (page.recenterVersion || 0) + 1
  const current = () => !page.disposed && version === page.recenterVersion
  const apply = scale => {
    if (!current()) return
    if (Number.isFinite(scale) && scale > 0) page.lastNativeScale = scale
    const point = getPoint()
    if (!point || !page.lastNativeScale) { retry(); return }
    applyAvatarView(page, point, scaleKey, page.lastNativeScale, current)
  }
  if (page.map?.getScale) page.map.getScale({ success: result => apply(result?.scale), fail: () => apply() })
  else apply()
}

function changeMapTilt(event) {
  const value = event.detail?.value
  if (!Number.isFinite(value)) return
  const skew = Math.max(0, Math.min(40, Math.round(value)))
  if (this.data.mapSkew === skew && this.data.mapSettings.skew === skew) return
  this.setData({ mapSkew: skew, mapSettings: { ...this.data.mapSettings, skew } })
  this.refreshMapAvatar?.()
}

function syncMapTilt(event) {
  const { detail } = event
  const phase = detail?.type || event.type
  const cause = detail?.causedBy || event.causedBy
  if (phase !== 'end' || cause === 'update' || !Number.isFinite(detail?.skew)) return
  const mapSkew = Math.max(0, Math.min(40, Math.round(detail.skew)))
  if (this.data.mapSkew === mapSkew) return
  this.setData({ mapSkew })
  this.refreshMapAvatar?.()
}

function toggleMapTilt() {
  this.setData({ mapTiltOpen: !this.data.mapTiltOpen })
}

module.exports = { STREET_SCALE, MAP_TILT_SETTINGS, avatarView, applyAvatarView, recenterAvatar,
  changeMapTilt, syncMapTilt, toggleMapTilt }

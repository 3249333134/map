const { screenPoint } = require('./map-shout')

const COMBO_GAP = 950
const LIMIT = 300
const LEVELS = [10, 20, 50, 100, LIMIT]
const MAX_PARTICLES = 22
const PARTICLE_LIFE = 900

function nextCombo(previous, now) {
  const count = now - (previous?.time ?? -Infinity) <= COMBO_GAP
    ? Math.min(LIMIT, previous.count + 1) : 1
  return {
    count, time: now,
    tier: LEVELS.filter(level => count >= level).length,
    burst: LEVELS.includes(count) && count !== previous?.count
  }
}

function scatter(value, strike, sequence) {
  const amount = strike.burst ? (strike.count === LIMIT ? 12 : 8) : strike.tier ? 3 : 1
  return Array.from({ length: amount }, (_, index) => {
    const direction = (sequence + index) * 2.39996
    const radius = (strike.burst ? 100 : 51) + (index % 3) * 15
    const x = Math.cos(direction) * radius
    const y = -28 - Math.abs(Math.sin(direction)) * radius
    const turn = Math.round(Math.cos(direction) * 48)
    return {
      key: `${sequence}-${index}`, time: strike.time, value,
      style: `--combo-x:${x.toFixed(1)}px;--combo-y:${y.toFixed(1)}px;--combo-turn:${turn}deg;--combo-size:${strike.burst ? 25 + index % 3 * 7 : 23 + index % 3 * 4}px;`
    }
  })
}

function clearReaction() {
  this.shoutCombo = null
  this.pendingShoutReaction = null
  clearTimeout(this.shoutComboTimer)
  if (!this.disposed && this.data.shoutReaction) this.setData({ shoutReaction: null })
}

function resetCombo() {
  clearReaction.call(this)
  this.shoutComboPoint = null
  this.shoutComboProjection = null
  if (!this.disposed && this.data.shoutAvatarTarget) this.setData({ shoutAvatarTarget: null })
}

function tapCombo(value) {
  const now = Date.now()
  const strike = nextCombo(this.shoutCombo, now)
  if (this.shoutCombo?.count === LIMIT && strike.count === LIMIT) return
  this.shoutCombo = strike
  const sequence = this.shoutComboSequence = (this.shoutComboSequence || 0) + 1
  const current = this.pendingShoutReaction
  const pendingParticles = (strike.count > 1 ? current?.particles || [] : [])
    .filter(item => now - item.time < PARTICLE_LIFE)
  this.pendingShoutReaction = {
    count: strike.count, tier: strike.tier, sequence,
    particles: pendingParticles.concat(scatter(value, strike, sequence)).slice(-MAX_PARTICLES),
    burst: strike.burst ? { value, sequence, finale: strike.count === LIMIT } : strike.count > 1 ? current?.burst || null : null
  }
  if (this.shoutComboPoint) this.setData({ shoutReaction: { ...this.pendingShoutReaction, ...this.shoutComboPoint } })
  else this.projectCombo()
  clearTimeout(this.shoutComboTimer)
  this.shoutComboTimer = setTimeout(() => clearReaction.call(this), strike.count === LIMIT ? 1450 : COMBO_GAP)
}

async function projectCombo() {
  if (this.shoutComboPoint || this.shoutComboProjection) return
  const marker = this.data.feedMode === 'people' ? this.data.ownMapMarker : this.data.deviceMapMarker
  if (!this.data.mapVisible || this.data.mapError || !marker || !this.windowWidth || !this.windowHeight) return
  const projection = this.shoutComboProjection = {}
  const mapBottom = this.windowHeight - this.data.panelHeight - this.data.panelBottom
  const anchorOffset = marker.height * (marker.anchor?.y ?? .5)
  const canAnchor = ({ x, y }) => x >= 0 && x <= this.windowWidth && y >= anchorOffset && y <= mapBottom
  const point = await screenPoint(this.map, marker, this.windowWidth, this.windowHeight, {
    accept: canAnchor,
    fallbackCamera: this.mapGestureMoved || this.data.mapSkew > 0 ? null : this.data
  })
  if (this.shoutComboProjection !== projection || this.disposed) return
  this.shoutComboProjection = null
  if (!point || !this.data.shoutOpen) return
  const top = point.y - anchorOffset
  this.shoutComboPoint = { x: point.x, y: top - 4, flipBurst: point.x > this.windowWidth - 140 }
  const shoutAvatarTarget = { x: point.x, y: top + marker.height / 2, width: Math.max(44, marker.width), height: Math.max(44, marker.height) }
  const shoutReaction = this.pendingShoutReaction ? { ...this.pendingShoutReaction, ...this.shoutComboPoint } : null
  this.setData({ shoutAvatarTarget, shoutReaction })
}

module.exports = { nextCombo, resetCombo, tapCombo, projectCombo }

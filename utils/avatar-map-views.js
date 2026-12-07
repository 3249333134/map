const { fourFrames } = require('./avatar-actions')

const MAP_ACTIONS = ['idle', 'walk']
const PITCHES = ['low', 'high']
const FACINGS = ['front', 'back', 'left', 'right']
const BUILT_INS = ['mika', 'sora', 'rin', 'luna', 'yuki', 'kira']

function viewKey(action, pitch, facing) { return [action, pitch, facing].join('-') }
function viewKeys(actions = MAP_ACTIONS) {
  return actions.flatMap(action => PITCHES.flatMap(pitch => FACINGS.map(facing => viewKey(action, pitch, facing))))
}
function mapSpriteKeys(action) { return FACINGS.map(facing => viewKey(action, 'high', facing)) }
const REFERENCE_GESTURES = ['highFive', 'attack'].map(action => viewKey(action, 'high', 'front'))
function hasMapAction(views, action) { return mapSpriteKeys(action).every(key => fourFrames(views?.[key])) }
function movementFacing(from, to) {
  const east = (to.longitude - from.longitude) * Math.cos(from.latitude * Math.PI / 180)
  const north = to.latitude - from.latitude
  if (!east && !north) return null
  return Math.abs(east) > Math.abs(north) ? (east > 0 ? 'right' : 'left') : (north > 0 ? 'back' : 'front')
}
function builtInFrame(avatarKey, key, frame) {
  const avatar = BUILT_INS.includes(avatarKey) ? avatarKey : BUILT_INS[0]
  return `/static/chibi-views/${avatar}-${key}-${frame}.png`
}

module.exports = { MAP_ACTIONS, PITCHES, FACINGS, REFERENCE_GESTURES, viewKey, viewKeys, mapSpriteKeys, hasMapAction, movementFacing, builtInFrame }

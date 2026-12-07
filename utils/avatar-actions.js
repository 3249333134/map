const ACTIONS = [
  { id: 'walk', label: '行走' },
  { id: 'highFive', label: '击掌' },
  { id: 'idle', label: '待机' },
  { id: 'attack', label: '攻击' }
]

function fourFrames(frames) {
  return Array.isArray(frames) && frames.length === 4 && frames.every(frame => typeof frame === 'string' && frame.length > 0)
}

module.exports = { ACTIONS, fourFrames }

const { test } = require('node:test')
const assert = require('node:assert/strict')
const api = require('../utils/api')
const avatar = require('../utils/own-map-avatar')
const shout = require('../utils/map-shout')
const { nextCombo } = require('../utils/shout-combo')

let definition
global.Page = page => { definition = page }
require('../pages/index/index')

function makePage() {
  const globalData = {}
  global.getApp = () => ({ globalData })
  global.wx = { showToast() {} }
  const page = {
    ...definition, data: structuredClone(definition.data),
    windowWidth: 375, windowHeight: 800, avatarFallback: { latitude: 30.65, longitude: 104.06 },
    map: { toScreenLocation({ success }) { success({ x: 170, y: 196 }) } },
    setData(patch) { Object.assign(this.data, patch) }
  }
  avatar.setPresence(page, null)
  return page
}

test('短语填入草稿，表情只在地图播放，未上图发送仅在本机显示', async () => {
  const page = makePage()
  const requests = []
  api.request = async (...args) => { requests.push(args) }
  page.openShout()
  assert.equal(page.data.shoutPublic, false)
  page.shoutInput({ detail: { value: '你好' } })
  page.quickShout({ currentTarget: { dataset: { text: '找搭子' } } })
  page.quickEmoji({ detail: { x: 60, y: 700 }, currentTarget: { dataset: { text: '❤️' } } })
  assert.deepEqual(requests, [])
  assert.equal(page.data.shoutText, '你好 找搭子')
  assert.equal(page.data.shoutEffect, null)
  assert.equal(page.data.shoutReaction, null)
  await Promise.resolve()
  assert.equal(page.data.shoutReaction.count, 1)
  assert.equal(page.data.shoutReaction.x, 170)
  assert.equal(page.data.shoutReaction.y, 140)
  assert.equal(shout.append('a'.repeat(79), '喊话'), null)
  page.shoutKeyboardChanged({ detail: { height: 280 } })
  assert.equal(page.data.shoutKeyboardHeight, 280)
  await page.publishShout()
  assert.deepEqual(requests, [])
  assert.equal(page.data.shoutKeyboardHeight, 0)
  assert.equal(page.data.shoutReaction, null)
  assert.equal(page.data.shoutEffect.text, '你好 找搭子')
  assert.equal(page.data.shoutEffect.particles.length, 0)
  assert.equal(page.data.ownMapMarker.callout, undefined)
  page.regionChanged({ type: 'begin', causedBy: 'gesture' })
  assert.equal(page.data.shoutEffect, null)
  assert.equal(page.data.ownMapMarker.callout.content, '你好 找搭子')
  avatar.setPresence(page, { ...page.avatarFallback, active: true, expiresAt: Date.now() + 10000, shout: '' })
  assert.equal(page.data.ownMapMarker.callout, undefined)
  assert.equal(page.privateShout, '')
})

test('第一次点击小人只打开喊话，弹窗内每次点击小人只加一颗爱心', async () => {
  const page = makePage()
  page.setData({ shoutText: '我的草稿' })
  const tap = { detail: { markerId: avatar.OWN_MARKER_ID } }
  page.markerTap(tap)
  await Promise.resolve()
  assert.equal(page.data.shoutOpen, true)
  assert.equal(page.data.shoutReaction, null)
  assert.deepEqual(page.data.shoutAvatarTarget, { x: 170, y: 170, width: 44, height: 52 })
  page.tapShoutAvatar()
  assert.equal(page.data.shoutReaction.count, 1)
  assert.equal(page.data.shoutReaction.particles[0].value, '❤️')
  page.markerTap(tap)
  assert.equal(page.data.shoutReaction.count, 2)
  assert.equal(page.data.shoutText, '我的草稿')
  page.closeShout()
  assert.equal(page.data.shoutAvatarTarget, null)
  assert.equal(page.data.shoutOpen, false)
  page.openShout()
  assert.equal(page.data.shoutReaction, null)
  page.closeShout()
})

test('快速连点逐级触发暴击，300 次收尾，停顿后重新计数', async () => {
  const bursts = []
  let strike
  for (let tap = 1; tap <= 305; tap += 1) {
    strike = nextCombo(strike, tap * 80)
    if (strike.burst) bursts.push([strike.count, strike.tier])
  }
  assert.deepEqual(bursts, [[10, 1], [20, 2], [50, 3], [100, 4], [300, 5]])
  assert.equal(strike.count, 300)
  assert.equal(nextCombo(strike, strike.time + 1000).count, 1)
  const page = makePage()
  page.openShout()
  for (let tap = 0; tap < 300; tap += 1) {
    page.quickEmoji({ currentTarget: { dataset: { text: '❤️' } } })
  }
  await Promise.resolve()
  assert.equal(page.data.shoutReaction.count, 300)
  assert.equal(page.data.shoutReaction.burst.finale, true)
  assert.ok(page.data.shoutReaction.particles.length <= 22)
  assert.equal(page.data.shoutText, '')
  page.closeShout()
  assert.equal(page.data.shoutReaction, null)
})

test('喊话弹窗可切换角色可见范围，保留草稿且发布位置时不附带喊话', async () => {
  const page = makePage()
  page.loadPeople = () => {}
  page.openShout()
  page.setData({ shoutText: '这段文字还没有发出' })
  page.chooseShoutPlace = async () => null
  const originalEnsureProfile = api.ensureProfile
  const originalRequest = api.request
  let choice = 1
  const requests = []
  wx.showActionSheet = async () => ({ tapIndex: choice })
  api.ensureProfile = async () => ({ nickname: '地图朋友' })
  api.request = async (action, input) => { requests.push({ action, input }); return { expiresAt: Date.now() + 20000 } }
  try {
    await page.chooseShoutVisibility()
    assert.equal(page.data.shoutPublic, false)
    assert.deepEqual(requests, [])
    const point = { latitude: 30.65, longitude: 104.06, place: '选定地点' }
    page.chooseShoutPlace = async () => point
    await page.chooseShoutVisibility()
    assert.deepEqual(requests, [{ action: 'presence.set', input: { ...point, mode: 'place', movementMode: 'stationary', shout: '' } }])
    assert.equal(page.data.shoutPublic, true)
    assert.equal(page.data.shoutOpen, true)
    assert.equal(page.data.shoutText, '这段文字还没有发出')
    choice = 0
    await page.chooseShoutVisibility()
    assert.equal(requests[1].action, 'presence.off')
    assert.equal(page.data.shoutPublic, false)
    assert.equal(page.data.shoutOpen, true)
    assert.equal(page.data.shoutText, '这段文字还没有发出')
  } finally {
    api.ensureProfile = originalEnsureProfile
    api.request = originalRequest
    page.closeShout()
  }
})

test('地图投影不支持时按未拖动的地图镜头定位，拖过地图后也不使用手指位置', async () => {
  const page = makePage()
  const { latitude, longitude } = page.avatarFallback
  Object.assign(page.data, { latitude, longitude, panelHeight: 84 })
  page.map = {}
  const tap = { detail: { x: 60, y: 720 }, currentTarget: { dataset: { text: '❤️' } } }
  page.openShout()
  page.quickEmoji(tap)
  await Promise.resolve()
  assert.equal(page.data.shoutReaction.x, 187.5)
  assert.equal(page.data.shoutReaction.y, 344)
  page.regionChanged({ type: 'begin', causedBy: 'drag' })
  page.quickEmoji(tap)
  await Promise.resolve()
  assert.equal(page.data.shoutReaction, null)
  assert.equal(page.data.shoutText, '')
  page.closeShout()
})

test('公开喊话审核失败保留草稿，成功后一次弹出并保留完整气泡', async () => {
  const page = makePage()
  const old = { ...page.avatarFallback, active: true, expiresAt: Date.now() + 10000, shout: '上次喊话' }
  page.setData({ ownPresence: old })
  avatar.setPresence(page, old)
  page.openShout()
  assert.equal(page.data.shoutPublic, true)
  page.shoutInput({ detail: { value: '❤️🐥🌼🍰' } })
  api.request = async () => { throw new Error('审核未通过') }
  await page.publishShout()
  assert.equal(page.data.shoutText, '❤️🐥🌼🍰')
  assert.equal(page.data.shoutEffect, null)
  assert.equal(page.data.shoutOpen, true)
  assert.equal(page.data.ownMapMarker.callout.content, old.shout)
  let finish, calls = 0
  api.request = async (action, input) => {
    assert.equal(action, 'presence.set')
    assert.equal(input.shout, '❤️🐥🌼🍰')
    calls += 1
    return new Promise(resolve => { finish = resolve })
  }
  const sending = page.publishShout()
  await page.publishShout()
  assert.equal(calls, 1)
  finish({ expiresAt: Date.now() + 20000 })
  await sending
  assert.equal(page.data.shoutEffect.particles.length, 6)
  assert.deepEqual(new Set(page.data.shoutEffect.particles.map(item => item.value)), new Set(['❤️', '🐥', '🌼']))
  page.clearShoutEffect()
  assert.equal(page.data.ownMapMarker.callout.content, '❤️🐥🌼🍰')
  assert.equal(page.data.scale, 18)
  assert.deepEqual(shout.particles('纯文字'), [])
})

test('原生投影不可用时使用实际视野，无法读取视野时保留普通气泡', async () => {
  const location = { latitude: 30.65, longitude: 104.06 }
  const map = {
    toScreenLocation({ fail }) { fail() },
    getCenterLocation({ success }) { success(location) },
    getScale({ success }) { success({ scale: 19 }) }
  }
  assert.deepEqual(await shout.screenPoint(map, location, 375, 800), { x: 187.5, y: 400 })
  assert.equal(await shout.screenPoint({}, location, 375, 800), null)
})

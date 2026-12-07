const { test } = require('node:test')
const assert = require('node:assert/strict')
const { avatarView, recenterAvatar, MAP_TILT_SETTINGS, changeMapTilt, syncMapTilt, toggleMapTilt } = require('../utils/map-view')
const api = require('../utils/api')
const avatar = require('../utils/own-map-avatar')
const library = require('../utils/avatar-library')
const { movementFacing } = require('../utils/avatar-map-views')
const { alphaBounds, spriteRow, buildAvatarArt } = require('../utils/map-avatar-art')
const { WIDTH, HEIGHT, FEET, WALK_FRAMES, WALK_SETTLE_FRAME, rasterize } = require('../utils/map-voxel-sprite')
const { portraitVolume } = require('../utils/portrait-volume')

test('当前 3D 模型读取失败时拒绝用形象图重新推算替代模型', async () => {
  let component
  global.Component = definition => { component = definition }
  try { require('../components/map-avatar-art/index') }
  finally { delete global.Component }
  const data = { source: '/reference.png', modelPath: '/saved-model.json' }
  let outcome
  let requestedPortrait = false
  global.wx = { getFileSystemManager: () => ({ readFileSync() { throw new Error('missing model') } }) }
  const query = {
    select() { return this },
    fields() { return this },
    exec(callback) { outcome = callback([{ node: { createImage() { requestedPortrait = true; return {} } } }]) }
  }
  const events = []
  const instance = { ...component.methods, data, ready: true, createSelectorQuery: () => query,
    triggerEvent: (name, detail) => events.push([name, detail]) }
  instance.compose()
  await outcome
  assert.deepEqual(events, [['artready', { ...data, failed: true }]])
  assert.equal(requestedPortrait, false)
})

test('旧形象从轮廓构建有圆度的体积并绘制完整步态和收步', () => {
  const width = 22, height = 32
  const image = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (y < 14 ? (x < 3 || x > 18) : (x < 7 || x > 14 || (y > 27 && x === 10))) continue
      image.set(y < 6 ? [80, 44, 36, 255] : [235, 150, 92, 255], (y * width + x) * 4)
    }
  }
  const model = portraitVolume(image, width, height)
  assert.ok(model.faces.some(([x, y, z, face]) => y > 24 && z >= 24 && face === 0))
  assert.ok(model.faces.some(([x, y, z, face]) => z < 17 && face === 1))
  const gait = new Set()
  for (let frame = 0; frame <= WALK_SETTLE_FRAME; frame++) {
    const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4)
    rasterize(pixels, model, { pitch: 'high', facing: 'right', action: 'walk', frame })
    gait.add(Buffer.from(pixels).toString('base64'))
  }
  assert.equal(gait.size, WALK_FRAMES + 1)
})

test('模型投影按朝向显示不同表面，行走帧改变姿态且脚底保持在基线附近', () => {
  const model = { size: 36, faces: [] }
  // A rectangular body with individually colored front, back, sides and top.
  const colors = [0xff0000, 0x0000ff, 0x00ff00, 0x00ff00, 0xffff00, 0xff00ff]
  for (let y = 0; y < 36; y++) {
    for (let x = 10; x < 26; x++) {
      for (let z = 15; z < 21; z++) {
        const surfaces = [z === 20, z === 15, x === 10, x === 25, y === 35, y === 0]
        surfaces.forEach((outside, dir) => {
          if (outside) model.faces.push([x, y, z, dir, colors[dir]])
        })
      }
    }
  }
  const draw = pose => {
    const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4)
    rasterize(pixels, model, pose)
    return pixels
  }
  const front = draw({ facing: 'front' })
  const back = draw({ facing: 'back' })
  const surfaces = pixels => {
    const values = new Set()
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3]) values.add([0, 1, 2].map(channel => Number(pixels[i + channel] > 0)).join(''))
    }
    return values
  }
  assert.deepEqual(surfaces(front), new Set(['110', '100', '010']))
  assert.deepEqual(surfaces(back), new Set(['110', '001', '010']))
  const high = draw({ facing: 'front', pitch: 'high' })
  const topPixels = pixels => pixels.filter((value, index) => index % 4 === 0 && value > 0 && pixels[index + 1] > 0).length
  assert.ok(topPixels(high) > topPixels(front))
  assert.ok(front.subarray((FEET - 2) * WIDTH * 4, (FEET + 2) * WIDTH * 4).some(value => value === 255))
  assert.notDeepEqual(draw({ action: 'walk', frame: 1 }), draw({ action: 'walk', frame: 3 }))
})

test('地图 Q 版头像裁掉透明边缘，放大头部并保留脚底位置', () => {
  const pixels = new Uint8ClampedArray(6 * 7 * 4)
  pixels[(1 * 6 + 1) * 4 + 3] = 255
  pixels[(5 * 6 + 4) * 4 + 3] = 255
  pixels[3] = 70
  assert.deepEqual(alphaBounds(pixels, 6, 7), { x: 1, y: 1, width: 4, height: 5 })
  assert.ok(spriteRow(.32).height > .4)
  assert.ok(spriteRow(.7).width < spriteRow(.2).width)
  assert.equal(spriteRow(1).height, 1)
})

test('单图的待机和步行动画分别绘制不同姿态', () => {
  const pixels = new Uint8ClampedArray(6 * 7 * 4).fill(255)
  function draw(action, frame) {
    const draws = []
    const context = {
      drawImage: (...args) => draws.push(args),
      getImageData: () => ({ data: pixels }),
      createLinearGradient: () => ({ addColorStop() {} }),
      fillRect() {}, beginPath() {}, ellipse() {}, fill() {}
    }
    assert.equal(buildAvatarArt({ getContext: () => context }, { width: 6, height: 7 }, action, frame), true)
    return draws
  }
  assert.notDeepEqual(draw('idle', 0), draw('idle', 2))
  assert.notDeepEqual(draw('walk', 0), draw('walk', 2))
})

test('单图在斜俯视下补上侧壁，并保留原有正面像素', () => {
  const width = 96
  const pixels = new Uint8ClampedArray(width * 112 * 4)
  const front = (40 * width + 40) * 4
  pixels.set([240, 180, 120, 255], front)
  let output
  const context = {
    drawImage() {}, fillRect() {}, beginPath() {}, ellipse() {}, fill() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    getImageData: (x, y, w) => ({ data: w === width ? pixels.slice() : new Uint8ClampedArray(6 * 7 * 4).fill(255) }),
    putImageData: image => { output = image.data }
  }
  assert.equal(buildAvatarArt({ getContext: () => context }, { width: 6, height: 7 }, 'idle', 0, 'high'), true)
  const side = (35 * width + 46) * 4
  assert.deepEqual(output.slice(front, front + 4), pixels.slice(front, front + 4))
  assert.equal(output[side + 3], 255)
  assert.ok(output[side] < output[front])
})

test('最快速度下的短距离行走仍播放完整步态', async t => {
  let home
  global.Page = definition => { home = definition }
  try { require('../pages/index/index') }
  finally { delete global.Page }
  const player = { isWalking: true }
  const played = []
  t.mock.method(avatar, 'faceMovement', () => {})
  t.mock.method(avatar, 'walk', (page, point) => played.push({ frame: page.walkCycleFrame, point }))
  const start = { latitude: 30.65, longitude: 104.06 }
  const target = { ...start, longitude: 104.06003 }
  await home.animateOwnMarkerFallback.call(player, start, target, 180, false)
  assert.deepEqual(played.map(({ frame }) => frame), Array.from({ length: WALK_FRAMES + 1 }, (_, frame) => frame))
  assert.deepEqual(played[0].point, start)
  assert.deepEqual(played.at(-1).point, target)
  assert.ok(played.slice(1).every(({ point }, i) => point.longitude > played[i].point.longitude))
})

function pageAt(panelHeight = 403) {
  return {
    windowHeight: 800,
    data: { panelHeight, panelBottom: 68, scale: 18, query: '公园', viewMode: 'detail' },
    setData(patch, callback) { Object.assign(this.data, patch); callback?.() }
  }
}

test('地图倾斜滑杆与双指手势同步，保留缩放和面板高度', () => {
  const page = pageAt()
  Object.assign(page.data, { mapSkew: 0, mapTiltOpen: false, mapSettings: MAP_TILT_SETTINGS })
  toggleMapTilt.call(page)
  assert.equal(page.data.mapTiltOpen, true)
  changeMapTilt.call(page, { detail: { value: 24 } })
  assert.equal(page.data.mapSkew, 24)
  assert.deepEqual(page.data.mapSettings, { ...MAP_TILT_SETTINGS, skew: 24 })
  syncMapTilt.call(page, { type: 'end', causedBy: 'update', detail: { skew: 0 } })
  assert.equal(page.data.mapSkew, 24)
  syncMapTilt.call(page, { detail: { type: 'end', causedBy: 'gesture', skew: 31.4 } })
  assert.equal(page.data.mapSkew, 31)
  assert.equal(page.data.mapSettings.skew, 24)
  changeMapTilt.call(page, { detail: { value: 0 } })
  assert.equal(page.data.mapSkew, 0)
  assert.equal(page.data.mapSettings.skew, 0)
  toggleMapTilt.call(page)
  assert.equal(page.data.mapTiltOpen, false)
  assert.equal(page.data.scale, 18)
  assert.equal(page.data.panelHeight, 403)
})

test('三个面板档位按实际缩放把形象移到可见地图的中心', () => {
  const point = { latitude: 30.65, longitude: 104.06 }
  const project = latitude => Math.asinh(Math.tan(latitude * Math.PI / 180))
  for (const panelHeight of [84, 403, 549]) {
    const page = pageAt(panelHeight)
    for (const scale of [12.5, 19.25]) {
      page.map = { getScale: ({ success }) => success({ scale }) }
      recenterAvatar(page, 'scale', () => point)
      const offset = (project(point.latitude) - project(page.data.latitude)) * 256 * 2 ** scale / (2 * Math.PI)
      const pixel = page.windowHeight / 2 - offset
      assert.ok(Math.abs(pixel - (page.windowHeight - panelHeight - 68) / 2) < 0.00001)
      assert.equal(page.data.longitude, point.longitude)
      assert.equal(page.data.scale, scale)
      assert.equal(page.data.panelHeight, panelHeight)
      assert.equal(page.data.viewMode, 'detail')
      assert.equal(page.data.query, '公园')
    }
  }
})

test('读取缩放失败时只用该页上次成功值，并忽略迟到的回中请求', () => {
  const page = pageAt()
  const point = { latitude: 30.65, longitude: 104.06 }
  let retries = 0
  let pending
  page.map = { getScale: ({ fail }) => fail() }
  recenterAvatar(page, 'scale', () => point, () => { retries += 1 })
  assert.equal(retries, 1)
  assert.equal(page.data.latitude, undefined)
  page.map = { getScale: ({ success }) => { pending = success } }
  recenterAvatar(page, 'scale', () => point)
  page.map = { getScale: ({ success }) => success({ scale: 20 }) }
  recenterAvatar(page, 'scale', () => point)
  pending({ scale: 15 })
  page.map = { getScale: ({ fail }) => fail() }
  recenterAvatar(page, 'scale', () => point)
  assert.equal(page.data.scale, 20)
  assert.equal(page.data.latitude, avatarView(point, page.data, 800, 20).latitude)
})

test('首页与服务共享稳定的私有预览、公开位置及行走坐标', async t => {
  const globalData = {}
  global.getApp = () => ({ globalData })
  global.wx = {}
  const saved = { latitude: 30.66, longitude: 104.07 }
  assert.equal(movementFacing(saved, { ...saved, latitude: 30.67 }), 'back')
  assert.equal(movementFacing(saved, { ...saved, latitude: 30.65 }), 'front')
  assert.equal(movementFacing(saved, { ...saved, longitude: 104.08 }), 'right')
  let presence = { ...saved, active: false, shout: '你好' }
  let profile = { id: 'me', avatarKey: 'luna' }
  api.config.demoMode = true
  api.request = async action => action === 'presence.me' ? presence : profile
  const home = { ...pageAt(), avatarFallback: { latitude: 30.65, longitude: 104.06 } }
  const service = { ...pageAt(), avatarFallback: { latitude: 31, longitude: 105 } }
  await avatar.load(home)
  assert.deepEqual(avatar.position(), saved)
  assert.equal(home.data.ownMapMarker.callout, undefined)
  assert.equal(home.data.ownMapMarker.iconPath, '/static/chibi-views/luna-idle-low-front-0.png')
  assert.equal(home.data.ownMapMarker.zIndex, 1000)
  const flatMarker = home.data.ownMapMarker
  home.data.mapSkew = 25
  avatar.render(home)
  const tiltedMarker = home.data.ownMapMarker
  assert.deepEqual(tiltedMarker.anchor, { x: .5, y: 1 })
  assert.equal(tiltedMarker.flat, false)
  assert.equal(tiltedMarker.latitude, flatMarker.latitude)
  assert.equal(tiltedMarker.longitude, flatMarker.longitude)
  assert.equal(tiltedMarker.iconPath, flatMarker.iconPath)
  assert.deepEqual([tiltedMarker.width, tiltedMarker.height], [flatMarker.width, flatMarker.height])
  home.data.mapSkew = 22
  avatar.render(home)
  assert.match(home.data.ownMapMarker.iconPath, /low-front/)
  home.data.mapSkew = 20
  avatar.faceMovement(saved, { ...saved, longitude: saved.longitude - .001 })
  home.isWalking = true
  home.walkFrame = 2
  avatar.render(home)
  assert.match(home.data.ownMapMarker.iconPath, /walk-low-left-2/)
  home.isWalking = false
  avatar.render(home)
  assert.match(home.data.ownMapMarker.iconPath, /idle-low-left-0/)
  home.walkFrame = null
  presence = null
  await avatar.load(service)
  assert.equal(service.data.ownMapMarker.id, home.data.ownMapMarker.id)
  assert.deepEqual(avatar.position(), saved)

  presence = { latitude: 30.68, longitude: 104.08, active: true, expiresAt: Date.now() + 60000 }
  profile = { id: 'me', avatarKey: 'luna', avatarFrameUrls: ['/static/custom-0.png', '/static/custom-1.png'] }
  await avatar.load(home)
  await new Promise(resolve => setImmediate(resolve))
  home.isWalking = true
  const walking = { latitude: 30.69, longitude: 104.09 }
  avatar.walk(home, walking, 1)
  assert.equal(home.data.ownMapMarker.iconPath, '/static/custom-1.png')
  await avatar.load(service)
  assert.deepEqual(avatar.position(), walking)
  assert.equal(service.data.ownMapMarker.latitude, walking.latitude)
  let getLocation
  wx.getLocation = options => { getLocation = options }
  home.map = service.map = { getScale: ({ success }) => success({ scale: 19.25 }) }
  const device = { latitude: 30.7, longitude: 104.1 }
  avatar.locateDevice(home, 'scale', { current: () => true })
  getLocation.success(device)
  avatar.locateDevice(service, 'mapScale', { current: () => true })
  getLocation.success(device)
  assert.equal(home.data.deviceMapMarker.longitude, device.longitude)
  assert.equal(service.data.deviceMapMarker.latitude, device.latitude)
  assert.equal(home.data.deviceMapMarker.iconPath, '/static/custom-0.png')
  assert.equal(service.data.deviceMapMarker.iconPath, '/static/custom-0.png')
  assert.equal(service.data.mapScale, 19.25)
  assert.deepEqual(avatar.position(), walking)
  t.mock.method(library, 'mapEntry', () => ({
    mapViews: {
      'walk-high-left': ['/custom-left-0.png', '/custom-left-1.png'],
      'idle-low-front': ['/legacy-flat-0.png'],
      'idle-high-front': ['/custom-overhead-0.png']
    }
  }))
  avatar.setPresence(home, presence, profile)
  home.isWalking = true
  home.walkFrame = 0
  avatar.walk(home, walking, 1)
  assert.equal(home.data.ownMapMarker.iconPath, '/custom-left-0.png')
  service.data.mapSkew = 0
  avatar.render(service)
  assert.equal(service.data.deviceMapMarker.iconPath, '/legacy-flat-0.png')
  service.data.mapSkew = 40
  avatar.render(service)
  assert.equal(service.data.deviceMapMarker.iconPath, '/legacy-flat-0.png')
  avatar.setPresence(home, null)
  assert.deepEqual(avatar.position(), saved)

  library.mapEntry.mock.mockImplementation(() => ({ referenceViews: true, modelPath: '/old-model.json',
    modelEngine: 'blender', baseImage2d: '/original-2d-avatar.png',
    mapViews: {
      'idle-high-front': ['/original-front.png'],
      'walk-high-left': ['/original-left-step-1.png', '/original-left-step-2.png']
    }
  }))
  home.isWalking = true
  home.walkFrame = 1
  avatar.setPresence(home, presence, profile)
  avatar.walk(home, walking, 1)
  assert.equal(home.data.ownMapMarker.iconPath, '/original-left-step-2.png')
  assert.deepEqual(home.data.ownMapMarker.anchor, { x: .5, y: 200 / 208 })
  assert.equal(home.data.ownMapHead, '/original-2d-avatar.png')
  assert.equal(home.data.ownMapModelPath || '', '')
  avatar.render(service)
  assert.equal(service.data.deviceMapMarker.iconPath, '/original-front.png')

  library.mapEntry.mock.mockImplementation(() => ({ baseImage: '/new-model-portrait.png', frames: [],
    actions: { walk: Array(4).fill('/same-pose.png') } }))
  home.isWalking = false
  avatar.setPresence(home, null, { avatarKey: 'mika' })
  assert.equal(home.data.ownMapMarker.iconPath, '/new-model-portrait.png')
  assert.equal(home.data.ownMapPortrait, '/new-model-portrait.png')
  avatar.acceptMapAvatarArt.call(home, { detail: { source: '/older-model.png', path: '/old-art.png' } })
  assert.equal(home.data.ownMapMarker.iconPath, '/new-model-portrait.png')
  avatar.acceptMapAvatarArt.call(home, { detail: { source: '/new-model-portrait.png', path: '/chibi.png' } })
  assert.equal(home.data.ownMapMarker.iconPath, '/chibi.png')
  assert.equal(home.data.ownMapHead, '/chibi.png')
  assert.equal(home.data.ownMapMarker.height, 56)
  const updates = []
  const setData = home.setData
  home.setData = function (patch) { updates.push(patch); setData.call(this, patch) }
  const frames = { idle: ['/chibi.png', '/idle-1.png', '/idle-2.png', '/idle-3.png'],
    walk: ['/walk-0.png', '/walk-1.png', '/walk-2.png', '/walk-3.png'] }
  avatar.acceptMapAvatarArt.call(home, { detail: { source: '/new-model-portrait.png', path: '/chibi.png', frames } })
  home.idleFrame = 0
  avatar.advanceIdle(home)
  assert.equal(home.data.ownMapMarker.iconPath, '/idle-1.png')
  home.isWalking = true
  home.walkFrame = 2
  avatar.walk(home, walking, 1)
  assert.equal(home.data.ownMapMarker.iconPath, '/walk-2.png')
  home.isWalking = false
  avatar.render(home)
  assert.equal(home.data.ownMapMarker.iconPath, '/idle-1.png')
  assert.equal(home.data.ownMapHead, '/chibi.png')
  assert.ok(updates.every(patch => !('ownMapHead' in patch) && !('ownMapPortrait' in patch)))
  avatar.setPresence(service, null, { avatarKey: 'mika' })
  assert.equal(service.data.deviceMapMarker.iconPath, '/new-model-portrait.png')

  library.mapEntry.mock.mockImplementation(() => ({
    baseImage: '/new-model-portrait.png', modelPath: '/current-model.json',
    actions: { idle: ['/flat-idle.png'], walk: ['/flat-walk.png'] }
  }))
  avatar.setPresence(home, null)
  assert.equal(home.data.ownMapModelPath, '/current-model.json')
  assert.equal(home.data.ownMapMarker, null)
  avatar.acceptMapAvatarArt.call(home, {
    detail: { source: '/new-model-portrait.png', modelPath: '/old-model.json', path: '/outdated.png' }
  })
  avatar.acceptMapAvatarArt.call(home, {
    detail: { source: '/new-model-portrait.png', modelPath: '/current-model.json', path: '/portrait-fallback.png' }
  })
  assert.equal(home.data.ownMapHead, '')
  assert.equal(home.data.ownMapMarker, null)
  avatar.acceptMapAvatarArt.call(home, {
    detail: {
      source: '/new-model-portrait.png', modelPath: '/current-model.json', geometry: true, path: '/voxel-portrait.png',
      frames: { idle: { left: ['/voxel-idle.png'], front: ['/voxel-portrait.png'] },
        walk: { left: ['/voxel-walk-0.png', '/voxel-walk-1.png'] } }
    }
  })
  const standing = home.data.ownMapMarker
  assert.equal(standing.iconPath, '/voxel-idle.png')
  assert.equal(standing.height, 100)
  home.isWalking = true
  home.walkFrame = 1
  avatar.render(home)
  assert.equal(home.data.ownMapMarker.iconPath, '/voxel-walk-1.png')
  assert.deepEqual({ ...home.data.ownMapMarker, iconPath: standing.iconPath }, standing)
  assert.equal(home.data.ownMapHead, '/voxel-portrait.png')
  assert.equal(home.data.deviceMapMarker.iconPath, '/voxel-portrait.png')
  const walkingMarker = home.data.ownMapMarker
  home.data.mapSettings = MAP_TILT_SETTINGS
  home.refreshMapAvatar = () => avatar.render(home)
  for (const angle of [0, 20, 25, 40]) {
    changeMapTilt.call(home, { detail: { value: angle } })
    assert.equal(home.data.mapSettings.skew, angle)
    assert.deepEqual(home.data.ownMapMarker, walkingMarker)
  }
  syncMapTilt.call(home, { detail: { type: 'end', causedBy: 'gesture', skew: 12 } })
  assert.equal(home.data.mapSkew, 12)
  assert.deepEqual(home.data.ownMapMarker, walkingMarker)
  assert.equal(home.data.ownMapHead, '/voxel-portrait.png')
  assert.deepEqual(home.data.ownMapMarker.anchor, standing.anchor)
  avatar.acceptMapAvatarArt.call(home, {
    detail: { source: '/new-model-portrait.png', modelPath: '/current-model.json', failed: true }
  })
  assert.equal(home.data.ownMapMarker.iconPath, '/voxel-walk-1.png')
  assert.equal(avatar.actionFrames('highFive'), undefined)
  avatar.acceptMapAvatarArt.call(home, {
    detail: { source: '/new-model-portrait.png', modelPath: '/current-model.json', geometry: true,
      path: '/voxel-portrait.png', highFive: ['/model-high-five.png'] }
  })
  assert.deepEqual(avatar.actionFrames('highFive'), ['/model-high-five.png'])
  avatar.setPresence(service, presence)
  assert.equal(service.data.ownMapModelReady, true)
  assert.equal(service.data.deviceMapMarker.iconPath, '/voxel-portrait.png')
  assert.equal(service.data.ownMapHead, '/voxel-portrait.png')
  library.mapEntry.mock.mockImplementation(() => ({
    baseImage: '/original.png', baseImage2d: '/head-2d.png',
    modelPath: '/blender.json', modelEngine: 'blender'
  }))
  avatar.setPresence(service, presence)
  avatar.acceptMapAvatarArt.call(service, {
    detail: { source: '/original.png', modelPath: '/blender.json', geometry: true,
      path: '/blender-front.png', frames: { idle: { front: ['/blender-front.png'] } } }
  })
  assert.equal(service.data.deviceMapMarker.iconPath, '/blender-front.png')
  assert.equal(service.data.ownMapHead, '/head-2d.png')
})

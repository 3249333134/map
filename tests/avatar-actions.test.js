const { test } = require('node:test')
const assert = require('node:assert/strict')
const library = require('../utils/avatar-library')
const generation = require('../utils/avatar-generation')
const { ACTIONS } = require('../utils/avatar-actions')
const { FACINGS, viewKey, hasMapAction } = require('../utils/avatar-map-views')
const { modelVertices } = require('../utils/voxel-avatar')

test('模型预览保留三维坐标，渲染与手势独立于微信的 renderer 属性', () => {
  const model = { version: 1, size: 36, faces: Array.from({ length: 6 }, (_, face) => [17, 17, 17, face, 0x884422]) }
  const vertices = modelVertices(model)
  assert.equal(vertices.length, 6 * 6 * 9)
  assert.deepEqual([...new Set(vertices.filter((byte, index) => index % 9 === 2))].sort(), [-1, 0])
  assert.throws(() => modelVertices({ ...model, faces: [[36, 0, 0, 0, 0]] }), /无效/)
  let definition
  global.Component = value => { definition = value }
  try { require('../components/voxel-avatar/index') }
  finally { delete global.Component }
  const camera = []
  let rendered = 0, disposed = 0
  const context = new Proxy({
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getUniformLocation: (_, name) => name,
    uniform2f(name, yaw, pitch) { if (name === 'camera') camera.push({ yaw, pitch }) },
    drawArrays() { rendered++ },
    deleteBuffer() { disposed++ }
  }, { get: (object, key) => object[key] || (() => ({})) })
  const pixels = []
  const nodes = {
    webgl: { getContext: () => context },
    software: { getContext: () => ({
      getImageData: (_, _y, width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: ({ data }) => pixels.push([...data])
    }) }
  }
  global.wx = { getFileSystemManager: () => ({ readFileSync: () => JSON.stringify(model) }) }
  const component = {
    ...definition.methods,
    data: { ...definition.data, modelPath: '/generated-model.json' },
    setData(patch, callback) { Object.assign(this.data, patch); callback?.() },
    createSelectorQuery() {
      return {
        select() { return this },
        fields() { return this },
        exec: callback => callback([{ node: this.data.software ? nodes.software : nodes.webgl, width: 240, height: 360 }])
      }
    }
  }
  Object.defineProperty(component, 'renderer', { get: () => 'webview' })
  definition.lifetimes.ready.call(component)
  assert.equal(rendered, 1)
  assert.equal(component.data.loading, false)
  component.start({ touches: [{ x: 100, y: 100 }] })
  component.move({ touches: [{ x: 150, y: 400 }] })
  assert.deepEqual(camera, [{ yaw: .30, pitch: .12 }, { yaw: 1.1, pitch: 1.1 }])
  component.end()
  component.move({ touches: [{ clientX: 170, clientY: 440 }] })
  assert.equal(rendered, 2)
  nodes.webgl.getContext = () => null
  component.loadModel()
  assert.equal(component.data.software, true)
  assert.equal(component.data.error, '')
  assert.equal(disposed, 1)
  assert.ok(pixels[0].some(value => value > 0))
  component.start({ touches: [{ clientX: 100, clientY: 100 }] })
  component.move({ touches: [{ clientX: 180, clientY: 115 }] })
  assert.notDeepEqual(pixels[1], pixels[0])
  definition.lifetimes.detached.call(component)
  component.move({ touches: [{ clientX: 200, clientY: 130 }] })
  assert.equal(pixels.length, 2)
})

test('生成完整四组，预览草稿在确认前独立，写入失败和过期草稿保留原动作', async () => {
  const files = new Map()
  const storage = new Map()
  let failIndex = false
  let requestOptions
  let response
  let modalAnswer = { confirm: true, content: '步幅大一点' }
  const globalData = {}
  const fs = {
    readFileSync(path) { if (!files.has(path)) throw Error('不存在'); return files.get(path) },
    writeFileSync(path, data) { files.set(path, data) },
    renameSync(source, destination) {
      if (failIndex) throw Error('写入失败')
      files.set(destination, files.get(source))
      files.delete(source)
    },
    readFile({ filePath, success, fail }) { if (files.has(filePath)) success({ data: files.get(filePath) }); else fail() },
    writeFile({ filePath, data, success }) { files.set(filePath, data); success() },
    copyFile({ srcPath, destPath, success, fail }) {
      if (!files.has(srcPath)) { fail(new Error('源文件不存在')); return }
      files.set(destPath, files.get(srcPath)); success()
    },
    unlinkSync(path) { files.delete(path) }
  }
  global.getApp = () => ({ globalData })
  global.wx = {
    env: { USER_DATA_PATH: '/local' },
    getFileSystemManager: () => fs,
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    showModal: async () => modalAnswer,
    request(options) { requestOptions = options; response(options) }
  }
  const frame = 'iVBORw0KGgoAAAA='
  const baseFrame = 'iVBORw0KGgoBBBB='
  const generated = Object.fromEntries(ACTIONS.map(({ id }) => [id, Array(4).fill(frame)]))
  let pageDefinition
  global.Page = value => { pageDefinition = value }
  wx.pageScrollTo = () => {}
  require('../pages/avatar/index')
  const page = { ...pageDefinition, data: { ...pageDefinition.data, character: '像素形象', style: 'mecha' },
    setData(patch, callback) { Object.assign(this.data, patch); callback?.() }, measureFooter() {} }
  response = options => options.success({ statusCode: 200, data: { baseImage: baseFrame, model: { version: 1, size: 36, faces: [] } } })
  await page.generate()
  assert.equal(requestOptions.data.action, 'model')
  assert.match(page.data.error, /完整的 3D 模型/)
  assert.equal(page.data.modelCandidate, '')
  await page.confirmBase()
  assert.deepEqual(library.read(), [])
  const model = { version: 1, size: 36, faces: Array.from({ length: 6 }, (_, face) => [10, 0, 18, face, 0x885522]) }
  response = options => options.success({ statusCode: 200, data: { baseImage: baseFrame, model } })
  await page.generate()
  assert.equal(requestOptions.data.action, 'model')
  assert.equal(files.get(page.data.baseCandidate), baseFrame)
  assert.deepEqual(JSON.parse(files.get(page.data.modelCandidate)), model)
  response = options => options.fail({ errMsg: 'request:fail timeout' })
  await page.confirmBase()
  assert.equal(requestOptions.data.action, 'model')
  const draft = library.read()[0]
  assert.equal(draft.frames.length, 0)
  assert.equal(files.get(draft.baseImage), baseFrame)
  assert.equal(draft.baseImage2d, '')
  assert.deepEqual(JSON.parse(files.get(draft.modelPath)), model)
  assert.equal(library.mapEntry({ avatarKey: 'mika' }).id, draft.id)
  assert.equal(page.data.baseCandidate, '')
  await assert.rejects(library.activate(draft, {}), /先生成四组动作/)
  await page.retryActions()
  assert.equal(requestOptions.data.action, 'all')
  assert.equal(requestOptions.data.reference, `data:image/png;base64,${baseFrame}`)
  response = options => options.success({ statusCode: 200, data: { actions: generated } })
  page.showEntry(draft)
  await page.retryActions()
  assert.equal(requestOptions.data.reference, `data:image/png;base64,${baseFrame}`)
  const original = library.read()[0]
  assert.equal(original.baseImage, draft.baseImage)
  assert.equal(original.modelPath, draft.modelPath)
  clearInterval(page.frameTimer)
  assert.equal(Object.values(library.read()[0].actions).flat().length, 16)
  assert.equal(Object.values(original.actions).flat().every(path => files.has(path)), true)

  let definition
  global.Component = value => { definition = value }
  require('../components/avatar-preview/index')
  const view = {
    ...definition.methods,
    data: { ...definition.data, open: true, entry: original, action: 'walk' },
    setData(patch) { Object.assign(this.data, patch) },
    triggerEvent(name, detail) { if (name === 'actionsaved') this.setData({ entry: detail.entry }) }
  }
  let finishGeneration
  let calls = 0
  response = options => {
    calls += 1
    finishGeneration = () => options.success({ statusCode: 200, data: { actions: { walk: generated.walk } } })
  }
  const generating = view.editAction()
  await view.editAction()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 1)
  finishGeneration()
  await generating
  response = options => options.success({ statusCode: 200, data: { actions: { walk: generated.walk } } })
  assert.equal(requestOptions.data.action, 'walk')
  assert.equal(requestOptions.data.prompt, '步幅大一点')
  assert.equal(requestOptions.data.reference, `data:image/png;base64,${baseFrame}`)
  assert.deepEqual(library.read()[0].actions, original.actions)
  view.compare({ currentTarget: { dataset: { version: 'old' } } })
  assert.deepEqual(view.data.playFrames, original.actions.walk)
  const discarded = view.candidate.frames
  modalAnswer = { confirm: false }
  await view.close()
  assert.equal(view.data.pending, true)
  view.discard()
  assert.equal(discarded.some(path => files.has(path)), false)

  modalAnswer = { confirm: true }
  await view.editAction()
  failIndex = true
  await view.confirm()
  assert.equal(view.data.pending, true)
  assert.deepEqual(library.read()[0].actions, original.actions)
  failIndex = false
  await view.confirm()
  assert.equal(view.data.pending, false)
  const saved = library.read()[0]
  assert.notDeepEqual(saved.actions.walk, original.actions.walk)
  for (const action of ['highFive', 'idle', 'attack']) assert.deepEqual(saved.actions[action], original.actions[action])
  assert.equal(saved.name, original.name)
  view.setData({ action: 'idle' })
  response = options => options.success({ statusCode: 200, data: { actions: { idle: generated.idle } } })
  await view.editAction()
  assert.equal(requestOptions.data.reference, `data:image/png;base64,${baseFrame}`)
  await view.confirm()
  const idleUpdated = library.read()[0]
  assert.equal(idleUpdated.baseImage, original.baseImage)
  assert.deepEqual(idleUpdated.actions.walk, saved.actions.walk)
  assert.notDeepEqual(idleUpdated.actions.idle, saved.actions.idle)
  storage.set('map-avatar-library-v1-active', { id: saved.id, avatarVersion: 'active-version' })
  assert.deepEqual(library.activeEntry({ avatarVersion: 'active-version' }).actions.walk, saved.actions.walk)
  assert.equal(library.activeEntry({ avatarVersion: 'different-avatar' }), null)
  await assert.rejects(library.replaceAction(saved.id, 'walk', saved.actions.walk, original.actions.walk), /已更新/)

  response = options => options.success({ statusCode: 200, data: { actions: { walk: [frame] } } })
  await assert.rejects(generation.stage({ action: 'walk' }), /缺少完整动作/)
  response = options => options.fail({ errMsg: 'request:fail timeout' })
  await assert.rejects(generation.stage({ action: 'walk' }), /超时/)
  await assert.rejects(generation.referenceFrom({ baseImage: '/missing.png', frames: saved.frames }), /无法读取/)

  const legacy = await library.add(original.frames, '旧形象')
  assert.deepEqual(library.read().find(entry => entry.id === legacy.id).actions, {})
  view.setData({ entry: legacy, action: 'attack' })
  response = options => options.success({ statusCode: 200, data: { baseImage: baseFrame } })
  await view.editAction()
  assert.equal(requestOptions.data.action, 'base')
  assert.equal(requestOptions.data.reference, `data:image/png;base64,${frame}`)
  assert.equal(library.read().find(entry => entry.id === legacy.id).baseImage, '')
  await view.confirm()
  assert.equal(view.data.action, 'attack')
  assert.deepEqual(view.data.entry.frames, legacy.frames)
  response = options => options.success({ statusCode: 200, data: { actions: { attack: generated.attack } } })
  await view.editAction()
  assert.equal(requestOptions.data.reference, `data:image/png;base64,${baseFrame}`)
  await view.confirm()
  const upgraded = library.read().find(entry => entry.id === legacy.id)
  assert.deepEqual(Object.keys(upgraded.actions), ['attack'])
  assert.equal(upgraded.frames.length, 4)
  view.setData({ entry: upgraded, action: 'base' })
  response = options => options.success({ statusCode: 200, data: { baseImage: baseFrame, model } })
  await view.upgradeModel({ currentTarget: { dataset: { kind: 'mesh' } } })
  assert.equal(requestOptions.data.reference, `data:image/png;base64,${baseFrame}`)
  assert.ok(view.data.modelCandidatePath)
  assert.equal(library.read().find(entry => entry.id === legacy.id).modelPath, '')
  await view.confirm()
  assert.deepEqual(JSON.parse(files.get(view.data.entry.modelPath)), model)
  assert.equal(view.data.entry.baseImage, upgraded.baseImage)
  assert.deepEqual(view.data.entry.actions, upgraded.actions)
  library.selectMapEntry(view.data.entry)
  assert.equal(library.mapEntry({ avatarVersion: 'active-version' }).id, legacy.id)

  view.setData({ entry: idleUpdated, action: 'mapViews' })
  let batches = []
  const validBatch = options => {
    const { mapAction, pitch, reference } = options.data
    assert.equal(reference, `data:image/png;base64,${baseFrame}`)
    assert.equal(pitch, 'shared')
    batches.push([mapAction, pitch])
    options.success({ statusCode: 200, data: { mapViews: Object.fromEntries(FACINGS.map(facing =>
      [viewKey(mapAction, 'high', facing), Array(4).fill(frame)])) } })
  }
  response = options => {
    if (batches.length) options.success({ statusCode: 200, data: { mapViews: {} } })
    else validBatch(options)
  }
  await view.generateMapViews()
  assert.match(view.data.error, /缺少完整/)
  assert.deepEqual(library.read().find(entry => entry.id === saved.id).mapViews, {})
  assert.equal([...files.keys()].some(path => path.includes('candidate')), false)

  response = validBatch
  let stillOpen = true
  response = options => { validBatch(options); stillOpen = false }
  assert.equal(await generation.stageMapViews(idleUpdated, () => stillOpen, () => {}), null)
  assert.equal([...files.keys()].some(path => path.includes('candidate')), false)
  response = validBatch
  batches = []
  await view.generateMapViews()
  assert.deepEqual(batches, [['idle', 'shared'], ['walk', 'shared']])
  assert.equal(view.candidate.frames.length, 32)
  view.selectMapView({ currentTarget: { dataset: { axis: '1' } }, detail: { value: '3' } })
  assert.deepEqual(view.data.playFrames, view.candidate.groups['idle-high-right'])
  view.nextMapFrame()
  assert.equal(view.data.current, 1)
  view.selectMapView({ currentTarget: { dataset: { axis: '1' } }, detail: { value: '1' } })
  assert.equal(view.data.current, 1)
  assert.equal(view.data.playFrames[1], view.candidate.groups['idle-high-back'][1])
  const discardedViews = view.candidate.frames
  view.discard()
  assert.equal(discardedViews.some(path => files.has(path)), false)
  await view.generateMapViews()
  failIndex = true
  await view.confirm()
  assert.equal(view.data.pending, true)
  assert.deepEqual(library.read().find(entry => entry.id === saved.id).mapViews, {})
  failIndex = false
  await view.confirm()
  const withViews = library.read().find(entry => entry.id === saved.id)
  assert.equal(Object.values(withViews.mapViews).flat().length, 32)
  assert.deepEqual(withViews.actions, idleUpdated.actions)
  const editedWalk = await library.replaceAction(saved.id, 'walk', idleUpdated.actions.walk, idleUpdated.actions.walk)
  assert.equal(hasMapAction(editedWalk.mapViews, 'walk'), false)
  assert.deepEqual(editedWalk.mapViews['idle-high-front'], withViews.mapViews['idle-high-front'])
  view.setData({ entry: editedWalk })
  batches = []
  await view.generateMapViews()
  assert.deepEqual(batches, [['walk', 'shared']])
  await view.confirm()
  assert.equal(Object.keys(library.read().find(entry => entry.id === saved.id).mapViews).length, 8)

  const referenceBatch = Object.fromEntries(['idle', 'walk'].flatMap(action => FACINGS.map(facing =>
    [viewKey(action, 'high', facing), Array(4).fill(baseFrame)])))
  referenceBatch['highFive-high-front'] = Array(4).fill(baseFrame)
  referenceBatch['attack-high-front'] = Array(4).fill(baseFrame)
  view.setData({ action: 'base' })
  response = options => options.success({ statusCode: 200, data: { mapViews: referenceBatch } })
  await view.generateMapViews({ currentTarget: { dataset: { kind: 'reference' } } })
  assert.equal(requestOptions.data.action, 'referenceViews')
  assert.equal(view.data.action, 'idle')
  assert.equal(view.candidate.frames.length, 40)
  assert.equal(library.read().find(entry => entry.id === saved.id).referenceViews, false)
  await view.confirm()
  const referenceEntry = library.read().find(entry => entry.id === saved.id)
  assert.equal(referenceEntry.referenceViews, true)
  assert.equal(referenceEntry.modelPath, withViews.modelPath)
  view.setData({ entry: referenceEntry, action: 'base' })
  view.syncFrames()
  assert.deepEqual(view.data.playFrames, FACINGS.map(facing => referenceEntry.mapViews[viewKey('idle', 'high', facing)][0]))
})

const config = require('../config/cloud')
const { ACTIONS, fourFrames } = require('./avatar-actions')
const { completeActions, removeFiles } = require('./avatar-library')
const { MAP_ACTIONS, REFERENCE_GESTURES, hasMapAction, mapSpriteKeys } = require('./avatar-map-views')
const { validModel } = require('./voxel-avatar')

const server = config.avatarServer || 'http://127.0.0.1:8765'

function request(payload) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: `${server}/generate-anime`, method: 'POST',
      header: { 'Content-Type': 'application/json' },
      data: payload, timeout: 240000,
      success(result) {
        if (result.statusCode === 200) resolve(result.data)
        else reject(new Error(result.data?.error || '生成失败，请检查生成服务和额度后重试'))
      },
      fail(error) {
        const message = error?.errMsg || ''
        const reason = /domain|域名|https|ssl|certificate/i.test(message)
          ? '生成服务地址被微信拦截，请检查开发工具的域名校验或真机 HTTPS 配置'
          : /timeout|timed out|超时/i.test(message)
            ? '等待形象生成超时，请稍后重试'
            : `连接不到生成服务（${server}），请确认本机生成服务正在运行`
        reject(new Error(reason))
      }
    })
  })
}

async function stage(payload) {
  const groups = (await request(payload))?.actions
  const actions = payload.action === 'all' ? ACTIONS.map(item => item.id) : [payload.action]
  return stageGroups(groups, actions)
}

async function stageGroups(groups, actions) {
  if (!actions.every(action => fourFrames(groups?.[action]) && groups[action].every(frame => frame.startsWith('iVBORw0KGgo')))) {
    throw new Error('生成结果缺少完整动作，请确认生成服务已更新并重试')
  }
  const token = Date.now() + '-' + Math.random().toString(36).slice(2, 10)
  const staged = {}
  const files = []
  const fs = wx.getFileSystemManager()
  try {
    for (const action of actions) {
      staged[action] = []
      for (const [index, data] of groups[action].entries()) {
        const filePath = `${wx.env.USER_DATA_PATH}/avatar-candidate-${token}-${action}-${index}.png`
        files.push(filePath)
        await new Promise((resolve, reject) => fs.writeFile({ filePath, data, encoding: 'base64', success: resolve, fail: reject }))
        staged[action].push(filePath)
      }
    }
    return staged
  } catch (_) {
    removeFiles(files)
    throw new Error('动作图片保存失败，请检查本机存储空间后重试')
  }
}

async function stageMapViews(entry, live, progress) {
  const reference = await referenceFrom(entry)
  const missing = MAP_ACTIONS.filter(action => !hasMapAction(entry.mapViews, action))
  const actions = missing.length ? missing : MAP_ACTIONS
  const staged = {}
  let completed = 0
  try {
    for (const mapAction of actions) {
      if (!live()) { removeFiles(Object.values(staged).flat()); return null }
      progress(++completed, actions.length)
      const response = await request({ action: 'mapViews', mapAction, pitch: 'shared', reference, style: entry.theme || 'fantasy' })
      if (!live()) { removeFiles(Object.values(staged).flat()); return null }
      Object.assign(staged, await stageGroups(response?.mapViews, mapSpriteKeys(mapAction)))
    }
    return staged
  } catch (error) {
    removeFiles(Object.values(staged).flat())
    throw error
  }
}

async function stageReferenceViews(entry) {
  const reference = await referenceFrom(entry)
  const response = await request({ action: 'referenceViews', reference })
  return stageGroups(response?.mapViews, [...MAP_ACTIONS.flatMap(mapSpriteKeys), ...REFERENCE_GESTURES])
}

async function stageBase(payload) {
  const image = (await request({ action: 'base', ...payload }))?.baseImage
  return stageBaseImage(image)
}

async function stageBaseImage(image) {
  if (typeof image !== 'string' || !image.startsWith('iVBORw0KGgo')) {
    throw new Error('生成服务未返回有效形象图，请确认服务已更新后重试')
  }
  const filePath = `${wx.env.USER_DATA_PATH}/avatar-candidate-${Date.now()}-${Math.random().toString(36).slice(2, 10)}-base.png`
  try {
    await new Promise((resolve, reject) => wx.getFileSystemManager().writeFile({ filePath, data: image, encoding: 'base64', success: resolve, fail: reject }))
    return filePath
  } catch (_) {
    removeFiles([filePath])
    throw new Error('形象图保存失败，请检查本机存储空间后重试')
  }
}

async function stageModel(payload) {
  const { model, baseImage, previewPalette } = await request({ ...payload, action: 'model' }) || {}
  if (!validModel(model)) throw new Error('服务未返回完整的 3D 模型，请确认生成服务已更新')
  if (payload.modelKind === 'blender' && model.engine !== 'blender') {
    throw new Error('当前生成服务没有返回 Blender 模型，请重启已更新的生成服务')
  }
  const base = await stageBaseImage(baseImage)
  const modelPath = base.replace(/\.png$/, '.json')
  try {
    await new Promise((resolve, reject) => wx.getFileSystemManager().writeFile({
      filePath: modelPath, data: JSON.stringify(model), encoding: 'utf8', success: resolve, fail: reject
    }))
    return { base, modelPath, modelResolution: model.resolution || model.size, surfaceRevision: model.surfaceRevision || 0,
      modelStyle: model.style || '', modelEngine: model.engine || '', previewPalette }
  } catch (_) {
    removeFiles([base, modelPath])
    throw new Error('3D 模型保存失败，请检查本机存储空间')
  }
}

function readReference(filePath, message) {
  return new Promise((resolve, reject) => {
    if (!filePath) { reject(new Error(message)); return }
    wx.getFileSystemManager().readFile({
      filePath, encoding: 'base64',
      success: result => {
        if (typeof result.data === 'string' && result.data.startsWith('iVBORw0KGgo')) resolve(`data:image/png;base64,${result.data}`)
        else reject(new Error(message))
      },
      fail: () => reject(new Error(message))
    })
  })
}

function referenceFrom(entry) { return readReference(entry.baseImage, '无法读取已确认的形象图，请重新打开形象后重试') }
function legacyReferenceFrom(entry) { return readReference(entry.frames[0], '无法读取旧形象的站立帧，请重新打开形象后重试') }

async function complete(entry) {
  const reference = await referenceFrom(entry)
  const staged = await stage({ action: 'all', style: entry.theme || 'fantasy', reference })
  try { return await completeActions(entry, staged) }
  finally { removeFiles(Object.values(staged).flat()) }
}

module.exports = { stage, stageBase, stageModel, stageMapViews, stageReferenceViews, referenceFrom, legacyReferenceFrom, complete }

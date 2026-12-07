const config = require('../config/cloud')
const { ACTIONS, fourFrames } = require('./avatar-actions')
const { MAP_ACTIONS, REFERENCE_GESTURES, viewKeys, mapSpriteKeys, hasMapAction } = require('./avatar-map-views')
const KEY = 'map-avatar-library-v1'
function indexPath() { return wx.env.USER_DATA_PATH + '/avatar-library-index.json' }

function restorePath(frame) {
  const name = frame.split('/').pop()
  return name.startsWith('avatar-library-') ? wx.env.USER_DATA_PATH + '/' + name : frame
}

function read() {
  let entries
  try { entries = JSON.parse(wx.getFileSystemManager().readFileSync(indexPath(), 'utf8')) } catch (_) {}
  if (!Array.isArray(entries)) {
    entries = wx.getStorageSync(KEY)
    if (Array.isArray(entries)) write(entries)
  }
  if (!Array.isArray(entries)) return []
  return entries.map(entry => ({
    ...entry,
    baseImage: entry.baseImage ? restorePath(entry.baseImage) : '',
    baseImage2d: entry.baseImage2d ? restorePath(entry.baseImage2d) : '',
    modelPath: entry.modelPath ? restorePath(entry.modelPath) : '',
    referenceViews: !!entry.referenceViews && MAP_ACTIONS.every(action => hasMapAction(entry.mapViews, action)),
    modelStyle: entry.modelStyle || (entry.modelPath?.includes('-papercraft-') ? 'papercraft' : ''),
    hasPapercraft: !!(entry.hasPapercraft || entry.modelStyle === 'papercraft' || entry.modelPath?.includes('-papercraft-')),
    frames: (entry.frames || []).map(restorePath),
    actions: Object.fromEntries(ACTIONS.filter(({ id }) => fourFrames(entry.actions?.[id]))
      .map(({ id }) => [id, entry.actions[id].map(restorePath)])),
    mapViews: Object.fromEntries([...viewKeys(MAP_ACTIONS.filter(action => hasMapAction(entry.mapViews, action))),
      ...(entry.referenceViews ? REFERENCE_GESTURES : [])]
      .filter(key => fourFrames(entry.mapViews?.[key]))
      .map(key => [key, entry.mapViews[key].map(restorePath)]))
  }))
}
function write(entries) {
  const fs = wx.getFileSystemManager()
  const temporary = indexPath() + '.tmp'
  fs.writeFileSync(temporary, JSON.stringify(entries), 'utf8')
  fs.renameSync(temporary, indexPath())
  try { wx.setStorageSync(KEY, entries) } catch (_) {}
}
function nameOf(value) {
  const name = String(value || '').trim()
  if (!name || name.length > 20) throw new Error('请填写 1～20 字的形象名称')
  return name
}
function rename(id, name) {
  const entries = read()
  const entry = entries.find(row => row.id === id)
  if (!entry) throw new Error('形象不存在，请刷新后重试')
  entry.name = nameOf(name)
  write(entries)
}
async function keepFile(source, destination) {
  let path = source
  if (/^https:\/\//.test(source)) {
    path = await new Promise((resolve, reject) => wx.downloadFile({
      url: source, success: result => result.statusCode === 200 ? resolve(result.tempFilePath) : reject(new Error('形象下载失败')), fail: reject
    }))
  }
  await new Promise((resolve, reject) => wx.getFileSystemManager().copyFile({
    srcPath: path, destPath: destination, success: resolve, fail: reject
  }))
  return destination
}
async function add(frames, name, sourceId = '') {
  const existing = read().find(row => sourceId && row.sourceId === sourceId)
  if (existing) return existing
  const safeName = nameOf(name)
  const id = Date.now() + '-' + Math.random().toString(36).slice(2, 8)
  const paths = await Promise.all(frames.map((frame, index) => keepFile(frame, `${wx.env.USER_DATA_PATH}/avatar-library-${id}-${index}.png`)))
  const entry = { id, name: safeName, frames: paths, createdAt: Date.now(), sourceId }
  const entries = read()
  write([entry, ...entries])
  return entry
}

function uniqueId() { return Date.now() + '-' + Math.random().toString(36).slice(2, 10) }

function removeFiles(paths) {
  const fs = wx.getFileSystemManager()
  for (const filePath of paths) {
    try { fs.unlinkSync(filePath) } catch (_) {}
  }
}

async function storeFrameGroups(id, groups, commit) {
  const destinations = []
  const saved = {}
  const revision = uniqueId()
  try {
    for (const [action, frames] of Object.entries(groups)) {
      if (!fourFrames(frames)) throw new Error('动作需要四张完整图片')
      saved[action] = []
      for (const [index, source] of frames.entries()) {
        const path = `${wx.env.USER_DATA_PATH}/avatar-library-${id}-${revision}-${action}-${index}.png`
        destinations.push(path)
        saved[action].push(await keepFile(source, path))
      }
    }
    return commit(saved)
  } catch (error) {
    removeFiles(destinations)
    throw error
  }
}

function compatibilityFrames(entry) {
  const { idle, walk, highFive } = entry.actions || {}
  const frames = [idle?.[0], walk?.[0], walk?.[2], highFive?.[2]].map((path, index) => path || entry.frames[index] || entry.frames[0])
  return frames.every(Boolean) ? frames : entry.frames
}

async function saveBase(source, { id, name, theme, modelSource, modelResolution, modelSurfaceRevision, modelEngine, previewPalette } = {}) {
  const avatarId = id || uniqueId()
  const draft = id ? null : { id: avatarId, name: nameOf(name), theme, actions: {}, frames: [], createdAt: Date.now() }
  const path = `${wx.env.USER_DATA_PATH}/avatar-library-${avatarId}-base-${uniqueId()}.png`
  const modelPath = modelSource ? `${wx.env.USER_DATA_PATH}/avatar-library-${avatarId}-model-${uniqueId()}.json` : ''
  try {
    await keepFile(source, path)
    if (modelPath) await keepFile(modelSource, modelPath)
    const entries = read()
    const entry = draft || entries.find(row => row.id === id)
    if (!entry) throw new Error('形象不存在，请重新打开形象库')
    if (entry.baseImage) throw new Error('形象图已确认，请重新打开预览')
    entry.baseImage = path
    if (Array.isArray(previewPalette) && previewPalette.length === 3) entry.previewPalette = previewPalette
    if (modelPath) {
      entry.modelPath = modelPath
      if (modelResolution) entry.modelResolution = modelResolution
      if (modelSurfaceRevision) entry.modelSurfaceRevision = modelSurfaceRevision
      if (modelEngine) entry.modelEngine = modelEngine
    }
    write(draft ? [entry, ...entries] : entries)
    return entry
  } catch (error) {
    removeFiles([path, modelPath].filter(Boolean))
    throw error
  }
}

async function saveModel(entry, source, { resolution, surfaceRevision, style, engine } = {}) {
  const path = `${wx.env.USER_DATA_PATH}/avatar-library-${entry.id}-model-${uniqueId()}.json`
  try {
    await keepFile(source, path)
    const entries = read()
    const current = entries.find(row => row.id === entry.id)
    if (!current || !entry.baseImage || current.baseImage !== entry.baseImage
      || (current.modelPath || '') !== (entry.modelPath || '')
      || !!current.referenceViews !== !!entry.referenceViews) {
      throw new Error('形象已更新，请重新打开预览')
    }
    current.modelPath = path
    current.modelStyle = style || ''
    current.modelEngine = engine || ''
    current.referenceViews = false
    if (style === 'papercraft') current.hasPapercraft = true
    if (resolution) current.modelResolution = resolution
    if (surfaceRevision) current.modelSurfaceRevision = surfaceRevision
    write(entries)
    if (entry.modelPath) removeFiles([entry.modelPath])
    return current
  } catch (error) {
    removeFiles([path])
    throw error
  }
}

async function completeActions(entry, groups) {
  if (!entry.baseImage || !ACTIONS.every(({ id }) => fourFrames(groups?.[id]))) {
    throw new Error('缺少已确认的形象图或完整动作')
  }
  const actionsToSave = Object.fromEntries(ACTIONS.map(({ id }) => [id, groups[id]]))
  return storeFrameGroups(entry.id, actionsToSave, actions => {
    const entries = read()
    const current = entries.find(row => row.id === entry.id)
    if (!current || current.baseImage !== entry.baseImage || current.frames.length) {
      throw new Error('形象已更新，请重新打开预览')
    }
    current.actions = actions
    current.frames = compatibilityFrames(current)
    write(entries)
    return current
  })
}

async function replaceAction(id, action, frames, previousFrames) {
  if (!ACTIONS.some(item => item.id === action)) throw new Error('动作类型无效')
  return storeFrameGroups(id, { [action]: frames }, saved => {
    const entries = read()
    const entry = entries.find(row => row.id === id)
    if (!entry) throw new Error('形象不存在，请关闭预览后重试')
    const previous = entry.actions[action]
    if (JSON.stringify(previous || []) !== JSON.stringify(previousFrames || [])) {
      throw new Error('这组动作已更新，请重新打开预览')
    }
    entry.actions = { ...entry.actions, ...saved }
    const stale = entry.referenceViews ? [] : viewKeys(MAP_ACTIONS.filter(id => id === action))
    const oldViews = stale.flatMap(key => entry.mapViews[key] || [])
    for (const key of stale) delete entry.mapViews[key]
    write(entries)
    removeFiles(oldViews)
    // Previously activated demo profiles may still reference older PNGs.
    return entry
  })
}

async function saveMapViews(entry, groups, { referenceViews = false } = {}) {
  const actions = MAP_ACTIONS.filter(action => hasMapAction(groups, action))
  const keys = [...actions.flatMap(mapSpriteKeys), ...(referenceViews ? REFERENCE_GESTURES : [])]
  if (!entry.baseImage || !keys.length || keys.length !== Object.keys(groups).length
      || !keys.every(key => fourFrames(groups[key]))
      || (referenceViews && actions.length !== MAP_ACTIONS.length)
      || !MAP_ACTIONS.every(action => actions.includes(action) || hasMapAction(entry.mapViews, action))) {
    throw new Error('地图视角缺少完整帧组')
  }
  return storeFrameGroups(entry.id, groups, saved => {
    const entries = read()
    const current = entries.find(row => row.id === entry.id)
    if (!current || current.baseImage !== entry.baseImage || (referenceViews && current.modelPath !== (entry.modelPath || '')) || actions.some(action =>
      JSON.stringify(current.actions[action]) !== JSON.stringify(entry.actions[action]))
      || [...viewKeys(), ...REFERENCE_GESTURES].some(key => JSON.stringify(current.mapViews[key]) !== JSON.stringify(entry.mapViews?.[key]))) {
      throw new Error('形象已更新，请重新打开预览')
    }
    const replaced = [...viewKeys(actions), ...REFERENCE_GESTURES]
    const old = replaced.flatMap(key => current.mapViews[key] || [])
    for (const key of replaced) delete current.mapViews[key]
    current.mapViews = { ...current.mapViews, ...saved }
    current.referenceViews = referenceViews
    write(entries)
    removeFiles(old)
    return current
  })
}

async function activate(entry, profile) {
  if (!entry.frames.length) throw new Error('请先生成四组动作')
  let ids = compatibilityFrames(entry)
  if (!config.demoMode) {
    const api = require('./api')
    ids = await Promise.all(ids.map(async filePath => {
      const reservation = await api.request('media.reserve', { extension: 'png' })
      const uploaded = await new Promise((resolve, reject) => wx.cloud.uploadFile({
        cloudPath: reservation.cloudPath, filePath, success: resolve, fail: reject
      }))
      await api.request('media.complete', { id: reservation.id, fileId: uploaded.fileID })
      return reservation.id
    }))
  }
  const saved = await require('./api').request('user.save', {
    nickname: profile.nickname, avatarKey: profile.avatarKey || 'mika', tags: profile.tags || [],
    avatarMediaId: ids[0], avatarFrameMediaIds: ids
  })
  const avatarVersion = config.demoMode ? saved.avatarVersion : `${ids[0]}:${ids.join(',')}`
  const selection = { id: entry.id, avatarVersion }
  const active = wx.getStorageSync(KEY + '-active')
  wx.setStorageSync(KEY + '-active', saved.avatarVersion === avatarVersion
    ? selection : { ...active, pending: selection })
  selectMapEntry(entry)
  return saved
}
async function includeCurrent(profile) {
  if (!profile?.avatarFrameUrls?.some(Boolean)) return read()
  const entries = read()
  const active = wx.getStorageSync(KEY + '-active')
  if (active?.pending?.avatarVersion === profile.avatarVersion && entries.some(entry => entry.id === active.pending.id)) {
    wx.setStorageSync(KEY + '-active', active.pending)
    return entries
  }
  if (active?.avatarVersion === profile.avatarVersion && entries.some(entry => entry.id === active.id)) return entries
  const found = entries.find(entry => entry.frames.length && (entry.sourceId === profile.avatarVersion || entry.frames[0] === profile.avatarUrl))
  const entry = found || await add(profile.avatarFrameUrls.filter(Boolean), '我的形象', profile.avatarVersion)
  wx.setStorageSync(KEY + '-active', { ...active, id: entry.id, avatarVersion: profile.avatarVersion })
  return read()
}
function activeId(profile) {
  const active = wx.getStorageSync(KEY + '-active')
  if (!profile?.avatarVersion) return ''
  if (active?.pending?.avatarVersion === profile.avatarVersion) return active.pending.id
  return active?.avatarVersion === profile.avatarVersion ? active.id : ''
}
function activeEntry(profile) {
  if (!profile || typeof wx.getStorageSync !== 'function') return null
  const id = activeId(profile)
  return id ? read().find(entry => entry.id === id) : null
}
function selectMapEntry(entry) {
  if (!entry?.baseImage && !entry?.frames?.length) throw new Error('请先确认形象')
  wx.setStorageSync(KEY + '-map-preview', entry.id)
  getApp().globalData.presenceDirty = true
}
function mapEntry(profile) {
  if (typeof wx.getStorageSync === 'function') {
    const id = wx.getStorageSync(KEY + '-map-preview')
    const entries = read()
    const selected = id && entries.find(entry => entry.id === id)
    if (selected) return selected
    const active = entries.find(entry => entry.id === activeId(profile))
    if (active) return active
    if (!isCustomAvatar(profile)) return entries.find(entry => entry.modelPath) || entries.find(entry => entry.baseImage)
    return null
  }
  return activeEntry(profile)
}
function isCustomAvatar(profile) {
  return !!(profile?.avatarFrameUrls?.some(Boolean) ||
    (profile?.avatarUrl && !/^\/static\/avatars\//.test(profile.avatarUrl)))
}
module.exports = { read, add, saveBase, saveModel, completeActions, replaceAction, saveMapViews, rename, activate,
  includeCurrent, activeId, activeEntry, mapEntry, selectMapEntry, isCustomAvatar, removeFiles }

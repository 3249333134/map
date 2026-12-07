const api = require('../../utils/api')
const { navigate } = require('../../utils/navigation')
const library = require('../../utils/avatar-library')
const { previewBackground } = require('../../utils/avatar-preview-theme')
const generation = require('../../utils/avatar-generation')

const styles = [
  { id: 'adventure', name: '热血冒险', hint: '海贼王式的热血冒险感', color: '#f5a14b' },
  { id: 'mecha', name: '未来机甲', hint: 'EVA式的未来科幻感', color: '#8e83d6' },
  { id: 'fantasy', name: '幻想旅者', hint: '原神式的幻想旅者感', color: '#69b7a3' }
]

// 参考图以 base64 随请求上传，服务端限制 7MB 字符且整体请求体不超过 8MB，
// 这里留足余量：超限的图片先缩尺寸，再逐级降低质量。
const REFERENCE_LIMIT = 2.5 * 1024 * 1024
const REFERENCE_SIDES = [1024, 768, 512]
const REFERENCE_QUALITIES = [82, 70, 58]

function imageInfo(src) {
  return new Promise((resolve, reject) => wx.getImageInfo({ src, success: resolve, fail: reject }))
}

function compressImage(options) {
  return new Promise((resolve, reject) => wx.compressImage({ ...options, success: result => resolve(result.tempFilePath), fail: reject }))
}

function readBase64(filePath) {
  return new Promise((resolve, reject) => wx.getFileSystemManager().readFile({
    filePath, encoding: 'base64', success: result => resolve(result.data), fail: reject
  }))
}

async function buildReference(src) {
  const info = await imageInfo(src)
  const longest = Math.max(info.width || 0, info.height || 0)
  const ratio = info.width && info.height ? info.height / info.width : 0
  for (const side of REFERENCE_SIDES) {
    for (const quality of REFERENCE_QUALITIES) {
      const options = { src, quality }
      if (longest > side) {
        options.compressedWidth = Math.round(info.width * (side / longest))
        options.compressedHeight = Math.round(info.width * (side / longest) * ratio)
      }
      let compressed
      try { compressed = await compressImage(options) } catch (_) { continue }
      const base64 = await readBase64(compressed)
      if (base64.length <= REFERENCE_LIMIT) {
        const mime = compressed.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'
        return { path: compressed, dataUrl: `data:${mime};base64,${base64}` }
      }
    }
  }
  return null
}

Page({
  data: {
    styles, entry: null, baseCandidate: '', modelCandidate: '',
    style: 'fantasy', franchise: '', character: '', prompt: '', referencePath: '',
    frames: [], avatarName: '', frameIndex: 0, previewOpen: false, generating: false, saving: false, error: '', footerHeight: 80, keyboardOpen: false
  },
  onLoad() { this.loadProfile() },
  onReady() { this.measureFooter() },
  onResize() { this.measureFooter() },
  measureFooter() {
    wx.nextTick(() => {
      if (this.disposed) return
      this.createSelectorQuery().select('.footer').boundingClientRect(rect => {
        if (!this.disposed && rect) this.setData({ footerHeight: Math.ceil(rect.height) + 16 })
      }).exec()
    })
  },
  keyboardChanged(event) {
    this.setData({ keyboardOpen: event.detail.height > 0 }, () => this.measureFooter())
  },
  onUnload() {
    this.disposed = true
    clearInterval(this.frameTimer)
    if (!this.savingBase) this.dropBaseCandidate()
  },
  async loadProfile() {
    try { this.profile = await api.request('user.me') }
    catch (error) { if (!this.disposed) this.setData({ error: error.message }) }
  },
  selectStyle(event) { this.setData({ style: event.currentTarget.dataset.id, error: '' }) },
  inputFranchise(event) { this.setData({ franchise: event.detail.value }) },
  inputCharacter(event) { this.setData({ character: event.detail.value }) },
  inputAvatarName(event) { this.setData({ avatarName: event.detail.value }) },
  inputPrompt(event) { this.setData({ prompt: event.detail.value }) },
  async chooseReference() {
    try {
      const result = await wx.chooseMedia({ count: 1, mediaType: ['image'], sizeType: ['compressed'] })
      const picked = result.tempFiles[0].tempFilePath
      const reference = await buildReference(picked)
      if (!reference) {
        this.setData({ referencePath: '', referenceDataUrl: '' })
        wx.showToast({ title: '参考图太大，请换一张照片', icon: 'none' })
        return
      }
      this.setData({ referencePath: picked, referenceDataUrl: reference.dataUrl, error: '' })
    } catch (_) { wx.showToast({ title: '未选择图片', icon: 'none' }) }
  },
  removeReference() { this.setData({ referencePath: '', referenceDataUrl: '' }) },
  async generate(event) {
    if (this.data.generating || this.data.saving || this.data.previewOpen) return
    const { style, franchise, character, prompt, referenceDataUrl } = this.data
    const modelKind = event?.currentTarget?.dataset?.kind || 'mesh'
    this.setData({ generating: true, error: '', modelGeneration: modelKind })
    try {
      const { base, modelPath, modelResolution, surfaceRevision, modelEngine, previewPalette } = await generation.stageModel({
        style, franchise, character, prompt, reference: referenceDataUrl || '', modelKind
      })
      if (this.disposed) { library.removeFiles([base, modelPath]); return }
      const name = this.data.avatarName.trim() || character.trim().slice(0, 20) || '新形象'
      this.dropBaseCandidate()
      this.baseTheme = style
      this.candidateModelSpec = { modelResolution, modelSurfaceRevision: surfaceRevision, modelEngine, previewPalette }
      this.setData({ baseCandidate: base, modelCandidate: modelPath, avatarName: name, stageTheme: previewBackground(previewPalette) })
      wx.pageScrollTo({ scrollTop: 0, duration: 180 })
    } catch (error) {
      if (!this.disposed) this.setData({ error: error.message || '形象保存失败，请重试' })
    } finally {
      if (!this.disposed) this.setData({ generating: false, modelGeneration: '' }, () => this.measureFooter())
    }
  },
  dropBaseCandidate() {
    const paths = [this.data.baseCandidate, this.data.modelCandidate].filter(Boolean)
    if (paths.length) library.removeFiles(paths)
  },
  async confirmBase() {
    if (this.data.generating || this.data.saving || !this.data.baseCandidate || !this.data.modelCandidate) return
    this.savingBase = true
    this.setData({ generating: true, error: '' })
    try {
      const entry = await library.saveBase(this.data.baseCandidate, {
        name: this.data.avatarName, theme: this.baseTheme, modelSource: this.data.modelCandidate, ...this.candidateModelSpec
      })
      this.dropBaseCandidate()
      if (this.disposed) return
      this.setData({ baseCandidate: '', modelCandidate: '' })
      this.showEntry(entry)
      library.selectMapEntry(entry)
      wx.showToast?.({ title: '已设为本机地图形象', icon: 'none' })
    } catch (error) {
      if (!this.disposed) this.setData({ error: error.message || '3D 模型保存失败，请重试' })
    } finally {
      this.savingBase = false
      if (!this.disposed) this.setData({ generating: false }, () => this.measureFooter())
      else this.dropBaseCandidate()
    }
  },
  async retryActions() {
    const { entry, generating } = this.data
    if (generating || !entry?.baseImage || entry.frames.length) return
    this.setData({ generating: true, error: '' })
    try {
      const completed = await generation.complete(entry)
      if (!this.disposed) this.showEntry(completed)
    } catch (error) {
      if (!this.disposed) this.setData({ error: error.message || '动作生成失败，请重试' })
    } finally {
      if (!this.disposed) this.setData({ generating: false }, () => this.measureFooter())
    }
  },
  showEntry(entry) {
    clearInterval(this.frameTimer)
    const frames = entry.actions.idle || entry.frames
    this.setData({ entry, frames, frameIndex: 0, stageTheme: previewBackground(entry.previewPalette) })
    if (frames.length > 1) this.frameTimer = setInterval(() => this.setData({ frameIndex: (this.data.frameIndex + 1) % frames.length }), 500)
  },
  actionSaved(event) { this.showEntry(event.detail.entry) },
  previewImage() { if (this.data.entry && !this.data.baseCandidate && !this.data.generating) this.setData({ previewOpen: true }) },
  closePreview() { this.setData({ previewOpen: false }) },
  async save() {
    if (this.data.saving || this.data.generating || !this.data.frames.length) return
    this.setData({ saving: true, error: '' })
    try {
      const profile = this.profile || await api.request('user.me')
      if (!profile?.nickname) throw new Error('请先在“我的”填写昵称')
      library.rename(this.data.entry.id, this.data.avatarName)
      await library.activate(this.data.entry, profile)
      wx.showToast({ title: '动漫形象已保存', icon: 'none' })
      setTimeout(() => { if (getCurrentPages().length > 1) wx.navigateBack(); else navigate('profile') }, 500)
    } catch (error) { if (!this.disposed) this.setData({ error: error.message }) }
    finally { if (!this.disposed) this.setData({ saving: false }) }
  }
})

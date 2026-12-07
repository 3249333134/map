const { ACTIONS } = require('../../utils/avatar-actions')
const library = require('../../utils/avatar-library')
const generation = require('../../utils/avatar-generation')
const { validPalette, previewBackground } = require('../../utils/avatar-preview-theme')
const { MAP_ACTIONS, FACINGS, viewKey, hasMapAction } = require('../../utils/avatar-map-views')

Component({
  properties: {
    open: { type: Boolean, value: false },
    frames: { type: Array, value: [] },
    entry: { type: Object, value: null }
  },
  data: { actions: [{ id: 'base', label: '形象图' }, ...ACTIONS],
    facings: FACINGS, mapActions: MAP_ACTIONS,
    viewSelection: [0, 0], viewProgress: '', modelCandidatePath: '', playing: true,
    action: 'idle', playFrames: [], missing: false, pending: false, basePending: false, candidateView: false, busy: false, error: '', current: 0, stageTheme: '', imageError: false },
  observers: {
    open(value) {
      if (value) {
        this.setData({ action: this.data.entry?.baseImage ? 'base' : 'idle', pending: false, basePending: false, candidateView: false, busy: false, error: '', stageTheme: '', viewSelection: [0, 0], viewProgress: '', current: 0, playing: true, modelCandidatePath: '' })
        this.syncFrames()
        wx.nextTick(() => this.prepare())
      } else this.resetPreview()
    },
    entry() {
      if (!this.data.open) return
      this.syncFrames()
      this.prepare()
    }
  },
  lifetimes: { detached() { this.resetPreview() } },
  methods: {
    resetPreview() {
      this.canvas = null
      this.session = (this.session || 0) + 1
      this.paletteRequest = null
      this.dropCandidate()
    },
    dropCandidate() {
      if (this.candidate && !this.committing) library.removeFiles(this.candidate.frames)
      this.candidate = null
      if (this.backGuard) {
        this.backGuard = false
        wx.disableAlertBeforeUnload?.({ fail() {} })
      }
    },
    syncFrames(entry = this.data.entry) {
      const { action, candidateView, frames } = this.data
      if (action === 'mapViews' && !this.data.basePending) {
        const [motion, facing] = this.data.viewSelection
        const views = candidateView ? { ...entry?.mapViews, ...this.candidate?.groups } : entry?.mapViews
        const spriteFrames = views?.[viewKey(MAP_ACTIONS[motion], 'high', FACINGS[facing])]
        this.setData({ playFrames: spriteFrames || [entry?.baseImage || entry?.frames?.[0]].filter(Boolean),
          missing: !spriteFrames, current: spriteFrames ? this.data.current : 0, imageError: false })
        return
      }
      const stored = entry?.actions?.[action]
      const legacy = entry?.frames || frames
      const original = this.data.basePending || action === 'base' || (!stored && entry?.baseImage)
        ? [entry?.baseImage || legacy[0]].filter(Boolean)
        : stored || (action === 'idle' ? legacy : legacy.slice(0, 1))
      const candidateGroups = candidateView && this.candidate?.referenceViews ? this.candidate.groups : null
      const views = candidateGroups || entry?.mapViews
      const referencePreview = (entry?.referenceViews || candidateGroups) && !this.data.basePending
        && !(candidateView && this.candidate?.modelPath)
      const referenceFrames = referencePreview && (action === 'base'
        ? FACINGS.map(facing => views[viewKey('idle', 'high', facing)][0])
        : views[viewKey(action, 'high', 'front')] || [views[viewKey('idle', 'high', 'front')][0]])
      const playFrames = referencePreview
        ? referenceFrames
        : candidateView && this.candidate && !this.candidate.modelPath ? this.candidate.frames : original
      const missing = action === 'base' ? !entry?.baseImage : !stored
      this.setData({ playFrames, missing: missing && !candidateView, current: 0, imageError: false })
    },
    selectAction(event) {
      if (this.data.busy || (this.data.pending && !this.data.referenceCandidate)) return
      this.setData({ action: event.currentTarget.dataset.action, error: '', current: 0, playing: true })
      this.syncFrames()
    },
    compare(event) {
      this.setData({ candidateView: event.currentTarget.dataset.version === 'new' })
      this.syncFrames()
    },
    selectMapView(event) {
      const selection = [...this.data.viewSelection]
      selection[Number(event.currentTarget.dataset.axis)] = Number(event.detail.value)
      this.setData({ viewSelection: selection })
      this.syncFrames()
    },
    nextMapFrame() {
      this.setData({ current: (this.data.current + 1) % this.data.playFrames.length })
    },
    togglePlayback() { this.setData({ playing: !this.data.playing }) },
    async generateMapViews(event) {
      const { entry, busy, pending } = this.data
      const referenceViews = event?.currentTarget?.dataset?.kind === 'reference'
      if (!entry?.id || (!referenceViews && !entry.frames.length) || busy || pending) return
      if (!entry.baseImage) { await this.generateLegacyBase(); return }
      const session = this.session
      const live = () => this.data.open && session === this.session
      this.setData({ busy: true, error: '', viewProgress: referenceViews ? '正在生成骨骼步态' : '' })
      try {
        const groups = referenceViews ? await generation.stageReferenceViews(entry)
          : await generation.stageMapViews(entry, live, (index, total) => {
            this.setData({ viewProgress: `正在生成第 ${index} / ${total} 组` })
          })
        if (!groups) return
        const frames = Object.values(groups).flat()
        if (!live()) { library.removeFiles(frames); return }
        const first = MAP_ACTIONS.findIndex(action => hasMapAction(groups, action))
        this.setData({ action: referenceViews ? 'idle' : 'mapViews', viewSelection: [first, 0], current: 0, playing: true })
        this.showCandidate({ id: entry.id, action: 'mapViews', groups, frames, entry, referenceViews })
      } catch (error) {
        if (live()) this.setData({ error: error.message || '地图视角生成失败，请重试' })
      } finally {
        if (live()) this.setData({ busy: false, viewProgress: '' })
      }
    },
    async close() {
      if (this.committing || this.closing) return
      if (this.data.pending || this.data.busy) {
        this.closing = true
        const answer = await wx.showModal({ title: '放弃本次修改？', content: '已保存的形象图和动作会保留。', confirmText: '放弃' }).catch(() => ({}))
        this.closing = false
        if (!answer.confirm || !this.data.open || this.committing) return
      }
      this.resetPreview()
      this.triggerEvent('close')
    },
    async editAction() {
      const { entry, action, busy, pending } = this.data
      if (!entry?.id || busy || pending) return
      if (!entry.baseImage) { await this.generateLegacyBase(); return }
      if (action === 'base' || !entry.frames.length) return
      const session = this.session
      const live = () => this.data.open && session === this.session
      const label = ACTIONS.find(item => item.id === action).label
      this.setData({ busy: true, error: '' })
      try {
        const result = await wx.showModal({ title: `修改${label}动作`, editable: true, placeholderText: '可填写方向、节奏、表情或特效', confirmText: '生成' })
        if (!live() || !result.confirm) return
        const reference = await generation.referenceFrom(entry)
        if (!live()) return
        const staged = await generation.stage({ action, style: entry.theme || 'fantasy', prompt: result.content || '', reference })
        if (!live()) { library.removeFiles(staged[action]); return }
        this.showCandidate({ id: entry.id, action, frames: staged[action], previous: entry.actions?.[action] })
      } catch (error) {
        if (live()) this.setData({ error: error.message || '动作生成失败，请重试' })
      } finally {
        if (live()) this.setData({ busy: false })
      }
    },
    showCandidate(candidate) {
      this.dropCandidate()
      this.candidate = candidate
      this.backGuard = true
      wx.enableAlertBeforeUnload?.({ message: '当前生成结果还未确认，离开后将放弃。', fail() {} })
      this.setData({ pending: true, basePending: candidate.action === 'base', candidateView: true,
        modelCandidatePath: candidate.modelPath || '', candidateModelStyle: candidate.modelStyle || '',
        referenceCandidate: !!candidate.referenceViews })
      this.syncFrames()
    },
    async upgradeModel(event) {
      const { entry, busy, pending } = this.data
      if (!entry?.baseImage || busy || pending) return
      const session = this.session
      const live = () => this.data.open && session === this.session
      const modelKind = event?.currentTarget?.dataset?.kind || 'blender'
      const sameEngine = entry.modelEngine === (modelKind === 'mesh' ? 'forma' : modelKind)
      this.setData({ busy: true, error: '', modelGeneration: modelKind })
      try {
        const reference = await generation.referenceFrom(entry)
        if (!live()) return
        const { base, modelPath, modelResolution, surfaceRevision, modelStyle, modelEngine } = await generation.stageModel({
          style: entry.theme || 'fantasy', reference, reusePrepared: true,
          modelKind,
          preparedAfterResolution: sameEngine ? entry.modelResolution || 0 : 0,
          preparedAfterSurface: sameEngine ? entry.modelSurfaceRevision || 0 : 0
        })
        if (!live()) { library.removeFiles([base, modelPath]); return }
        this.showCandidate({ action: 'model', entry, frames: [base, modelPath], modelPath, modelResolution, surfaceRevision, modelStyle, modelEngine })
      } catch (error) {
        if (live()) this.setData({ error: error.message || '3D 模型生成失败，请重试' })
      } finally {
        if (live()) this.setData({ busy: false, modelGeneration: '' })
      }
    },
    useLocalAvatar() {
      if (this.data.busy || this.data.pending) return
      try {
        library.selectMapEntry(this.data.entry)
        wx.showToast({ title: '已切换本机地图形象', icon: 'none' })
      } catch (error) {
        this.setData({ error: error.message })
      }
    },
    async generateLegacyBase() {
      const { entry, busy } = this.data
      if (!entry?.id || entry.baseImage || busy) return
      const session = this.session
      const live = () => this.data.open && session === this.session
      this.setData({ busy: true, error: '' })
      try {
        const reference = await generation.legacyReferenceFrom(entry)
        if (!live()) return
        const path = await generation.stageBase({ style: entry.theme || 'fantasy', reference })
        if (!live()) { library.removeFiles([path]); return }
        this.showCandidate({ id: entry.id, action: 'base', frames: [path] })
      } catch (error) {
        if (live()) this.setData({ error: error.message || '形象图生成失败，请重试' })
      } finally {
        if (live()) this.setData({ busy: false })
      }
    },
    async completeActions() {
      const { entry, busy } = this.data
      if (!entry?.baseImage || entry.frames.length || busy) return
      const session = this.session
      const live = () => this.data.open && session === this.session
      this.setData({ busy: true, error: '' })
      try {
        const completed = await generation.complete(entry)
        if (live()) this.triggerEvent('actionsaved', { entry: completed })
      } catch (error) {
        if (live()) this.setData({ error: error.message || '动作生成失败，请重试' })
      } finally {
        if (live()) this.setData({ busy: false })
      }
    },
    discard() {
      if (this.data.busy) return
      this.dropCandidate()
      this.setData({ pending: false, basePending: false, candidateView: false, error: '', modelCandidatePath: '' })
      this.syncFrames()
    },
    async confirm() {
      if (!this.candidate || this.data.busy) return
      const candidate = this.candidate
      const session = this.session
      const live = () => this.data.open && session === this.session
      this.committing = true
      this.setData({ busy: true, error: '' })
      try {
        const isBase = candidate.action === 'base'
        let entry
        if (isBase) entry = await library.saveBase(candidate.frames[0], { id: candidate.id })
        else if (candidate.action === 'model') entry = await library.saveModel(candidate.entry, candidate.modelPath, {
          resolution: candidate.modelResolution, surfaceRevision: candidate.surfaceRevision, style: candidate.modelStyle, engine: candidate.modelEngine
        })
        else if (candidate.action === 'mapViews') entry = await library.saveMapViews(candidate.entry, candidate.groups, {
          referenceViews: candidate.referenceViews
        })
        else entry = await library.replaceAction(candidate.id, candidate.action, candidate.frames, candidate.previous)
        this.committing = false
        if (!live()) { library.removeFiles(candidate.frames); return }
        this.dropCandidate()
        this.setData({ pending: false, basePending: false, candidateView: false, modelCandidatePath: '' })
        this.syncFrames(entry)
        if (!isBase) getApp().globalData.presenceDirty = true
        this.triggerEvent('actionsaved', { entry })
      } catch (error) {
        if (live()) this.setData({ error: error.message || '替换失败，请重试' })
        else library.removeFiles(candidate.frames)
      } finally {
        this.committing = false
        if (live()) this.setData({ busy: false })
      }
    },
    imageFailed() { this.setData({ imageError: true }) },
    change(event) { this.setData({ current: event.detail.current }) },
    prepare() {
      const request = this.paletteRequest = {}
      const entry = this.data.entry
      const saved = entry?.previewPalette
      this.alternateBackground = false
      this.palette = validPalette(saved) ? saved : null
      this.applyBackground()
      if (this.palette) return
      const source = entry?.baseImage || entry?.frames?.[0] || this.data.playFrames[0]
      if (!source) return
      const current = () => this.data.open && this.paletteRequest === request
      this.createSelectorQuery().select('#palette-sampler').fields({ node: true }).exec(([result]) => {
        if (!current() || !result?.node) return
        const canvas = result.node
        canvas.width = canvas.height = 40
        const image = canvas.createImage()
        image.onload = () => {
          if (!current()) return
          try {
            const context = canvas.getContext('2d')
            context.drawImage(image, 0, 0, 40, 40)
            const pixels = context.getImageData(0, 0, 40, 40).data
            const colors = new Map()
            for (let i = 0; i < pixels.length; i += 4) {
              const [r, g, b, alpha] = pixels.slice(i, i + 4)
              const chroma = Math.max(r, g, b) - Math.min(r, g, b)
              if (alpha < 192 || chroma < 24 || Math.max(r, g, b) < 54) continue
              const key = [r, g, b].map(value => Math.floor(value / 40)).join(',')
              const bin = colors.get(key) || { weight: 0, rgb: [0, 0, 0] }
              const weight = Math.min(90, chroma) * (r > g && g > b && r - g < 48 ? .4 : 1)
              bin.weight += weight
              bin.rgb = bin.rgb.map((sum, channel) => sum + [r, g, b][channel] * weight)
              colors.set(key, bin)
            }
            const dominant = [...colors.values()].sort((a, b) => b.weight - a.weight)[0]
            if (dominant) {
              this.palette = dominant.rgb.map(channel => Math.round(channel / dominant.weight))
              this.applyBackground()
            }
          } catch (_) {
            // The neutral preview remains usable when the image cannot be sampled.
          }
        }
        image.src = source
      })
    },
    applyBackground() {
      this.setData({ stageTheme: previewBackground(this.palette, this.alternateBackground) })
    },
    randomize() {
      this.alternateBackground = !this.alternateBackground
      this.applyBackground()
    }
  }
})

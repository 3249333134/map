const { buildAvatarArt } = require('../../utils/map-avatar-art')
const { FACINGS } = require('../../utils/avatar-map-views')
const { validModel } = require('../../utils/voxel-avatar')
const { drawVoxelSprite, WALK_FRAMES } = require('../../utils/map-voxel-sprite')
const { portraitVolume } = require('../../utils/portrait-volume')

Component({
  properties: { source: String, modelPath: String },
  observers: { 'source, modelPath'() { if (this.ready) this.compose() } },
  lifetimes: {
    ready() { this.ready = true; this.compose() },
    detached() { this.ready = false; this.version = (this.version || 0) + 1 }
  },
  methods: {
    exportFrame(canvas) {
      return new Promise((resolve, reject) => wx.canvasToTempFilePath({
        canvas, fileType: 'png', success: ({ tempFilePath }) => resolve(tempFilePath), fail: reject
      }, this))
    },
    async composeModel(canvas, model, current, publish, portrait) {
      const frames = { idle: {}, walk: {} }
      for (const facing of FACINGS) {
        for (const action of ['idle', 'walk']) {
          const paths = frames[action][facing] = []
          const frameNumbers = action === 'idle' ? [0, 2] : Array.from({ length: WALK_FRAMES + 1 }, (_, frame) => frame)
          for (const frame of frameNumbers) {
            if (!current()) return
            if (portrait && facing === 'front' && action === 'idle' && frame === 0) {
              paths.push(portrait)
              continue
            }
            drawVoxelSprite(canvas, model, { facing, action, frame })
            const path = await this.exportFrame(canvas)
            if (!current()) return
            paths.push(path)
          }
        }
        publish({ idle: { ...frames.idle }, walk: { ...frames.walk } }, frames.idle.front[0])
      }
      return frames
    },
    compose() {
      const { source, modelPath } = this.data
      if (source === this.composingSource && modelPath === this.composingModelPath) return
      this.composingSource = source
      this.composingModelPath = modelPath
      const version = this.version = (this.version || 0) + 1
      const current = () => this.ready && this.version === version
        && this.data.source === source && this.data.modelPath === modelPath
      if (!source && !modelPath) return
      this.createSelectorQuery().select('#art').fields({ node: true }).exec(async results => {
        const canvas = results?.[0]?.node
        if (!current()) return
        if (!canvas) {
          if (modelPath) this.triggerEvent('artready', { source, modelPath, failed: true })
          return
        }
        const publish = (frames, path, geometry = false, extra = {}) => {
          if (current()) this.triggerEvent('artready', { source, modelPath, path, geometry, frames, ...extra })
        }
        if (modelPath) {
          try {
            const model = JSON.parse(wx.getFileSystemManager().readFileSync(modelPath, 'utf8'))
            if (!validModel(model)) throw new Error('模型数据无效')
            drawVoxelSprite(canvas, model, { facing: 'front' })
            const portrait = await this.exportFrame(canvas)
            if (!current()) return
            publish({ idle: { front: [portrait] } }, portrait, true)
            const frames = await this.composeModel(canvas, model, current, (views, path) => publish(views, path, true), portrait)
            if (!current() || !frames) return
            const highFive = []
            for (let frame = 0; frame < 4; frame++) {
              if (!current()) return
              drawVoxelSprite(canvas, model, { action: 'highFive', facing: 'front', frame })
              highFive.push(await this.exportFrame(canvas))
            }
            publish(null, portrait, true, { highFive })
          } catch (_) {
            if (current()) this.triggerEvent('artready', { source, modelPath, failed: true })
          }
          return
        }
        if (!current() || !source) return
        const image = canvas.createImage()
        image.onload = async () => {
          if (!current()) return
          try {
            const scale = Math.min(1, 192 / Math.max(image.width, image.height))
            canvas.width = Math.max(1, Math.round(image.width * scale))
            canvas.height = Math.max(1, Math.round(image.height * scale))
            const context = canvas.getContext('2d')
            context.drawImage(image, 0, 0, canvas.width, canvas.height)
            const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
            const model = portraitVolume(pixels.data, canvas.width, canvas.height)
            if (model && await this.composeModel(canvas, model, current, (views, path) => publish(views, path, true))) return
          } catch (_) {
            // Retain the portrait animation if its volume cannot be exported.
          }
          try {
            const frames = { idle: [], walk: [] }
            for (const action of ['walk', 'idle']) {
              for (let frame = 0; frame < 4; frame++) {
                if (!current() || !buildAvatarArt(canvas, image, action, frame)) return
                const path = await this.exportFrame(canvas)
                if (!current()) return
                frames[action].push(path)
              }
            }
            publish(frames, frames.idle[0])
          } catch (_) {
            // Keep previously loaded frames when native export is unavailable.
          }
        }
        image.src = source
      })
    }
  }
})

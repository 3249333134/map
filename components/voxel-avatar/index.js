const { createRenderer, validModel } = require('../../utils/voxel-avatar')
const { WIDTH, HEIGHT, WALK_FRAMES, rasterize } = require('../../utils/map-voxel-sprite')

// Keep the preview state off the component instance, whose renderer belongs to WeChat.
const previews = new WeakMap()

function release(state) {
  const view = state?.view
  if (state) {
    clearInterval(state.timer)
    state.view = null
  }
  view?.dispose?.()
}

function touchPoint(event) {
  const touch = event.touches?.[0]
  const x = touch?.clientX ?? touch?.x ?? touch?.pageX
  const y = touch?.clientY ?? touch?.y ?? touch?.pageY
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
}

Component({
  properties: {
    modelPath: String,
    motion: { type: String, value: 'base' },
    facing: { type: String, value: 'front' }
  },
  observers: { 'modelPath, motion, facing'() { if (previews.has(this)) this.loadModel() } },
  data: { error: '', loading: true, software: false, previewWidth: 0, previewHeight: 0, paper: false, walking: false },
  lifetimes: {
    ready() { previews.set(this, {}); this.loadModel() },
    detached() {
      const state = previews.get(this)
      previews.delete(this)
      release(state)
    }
  },
  methods: {
    loadModel(forceSoftware = false) {
      const state = previews.get(this)
      if (!state) return
      release(state)
      state.touch = null
      state.yaw = ({ front: .30, back: Math.PI, left: -Math.PI / 2, right: Math.PI / 2 })[this.data.facing] ?? .30
      state.pitch = .12
      const path = this.data.modelPath
      const request = state.request = {}
      const current = () => previews.get(this) === state && state.request === request && this.data.modelPath === path
      const fail = error => {
        if (current()) this.setData({ loading: false, error })
      }
      this.setData({ loading: !!path, error: '', walking: false, paper: false })
      state.walking = false
      state.frame = 0
      if (!path) return
      let model
      try {
        model = JSON.parse(wx.getFileSystemManager().readFileSync(path, 'utf8'))
        if (!validModel(model)) throw new Error('模型数据无效')
        if (model.engine === 'blender' && model.surfaceRevision >= 2 && (!this.data.facing || this.data.facing === 'front')) {
          state.yaw = .10
        }
      } catch (_) {
        fail('无法读取 3D 模型，请重新打开预览')
        return
      }
      const prepare = software => {
        const motion = this.data.motion || 'base'
        this.setData({ software, paper: motion === 'base' && (model.engine === 'blender' || model.style === 'papercraft'), previewWidth: 0, previewHeight: 0 }, () => {
          if (!current()) return
          const selector = software ? '#avatar-model-software' : '#avatar-model'
          this.createSelectorQuery().select(selector).fields({ node: true, size: true }).exec(results => {
            if (!current()) return
            try {
              const { node, width, height } = results?.[0] || {}
              if (!node || !width || !height) throw new Error('画布未就绪')
              if (software) {
                const pixelScale = model.version === 2 ? 2 : 1
                node.width = WIDTH * pixelScale
                node.height = HEIGHT * pixelScale
                const context = node.getContext('2d')
                const image = context.getImageData(0, 0, node.width, node.height)
                state.view = { draw(yaw, pitch) {
                  image.data.fill(0)
                  rasterize(image.data, model, { orbit: { yaw, pitch }, pixelScale,
                    action: state.walking ? 'walk' : motion === 'base' ? 'idle' : motion, frame: state.frame })
                  context.putImageData(image, 0, 0)
                } }
              } else {
                const ratio = Math.min(2, wx.getWindowInfo?.().pixelRatio || 1)
                node.width = Math.round(width * ratio)
                node.height = Math.round(height * ratio)
                state.view = createRenderer(node, width, height, model)
              }
              state.view.draw(state.yaw, state.pitch)
              if (software && motion !== 'base') {
                const frames = motion === 'walk' ? WALK_FRAMES : 4
                state.timer = setInterval(() => {
                  state.frame = (state.frame + 1) % frames
                  state.view?.draw(state.yaw, state.pitch)
                }, motion === 'walk' ? 72 : 180)
              }
              const previewWidth = software ? Math.min(width, height * WIDTH / HEIGHT) : 0
              this.setData({ loading: false, previewWidth, previewHeight: previewWidth * HEIGHT / WIDTH })
            } catch (_) {
              release(state)
              if (software) fail('3D 模型预览失败，请重新打开预览')
              else prepare(true)
            }
          })
        })
      }
      prepare(forceSoftware || model.engine === 'blender' || model.style === 'papercraft' || this.data.software)
    },
    togglePaperWalk() {
      const state = previews.get(this)
      if (!state?.view || !this.data.paper) return
      clearInterval(state.timer)
      state.walking = !state.walking
      state.frame = 0
      this.setData({ walking: state.walking })
      state.view.draw(state.yaw, state.pitch)
      if (state.walking) state.timer = setInterval(() => {
        state.frame = (state.frame + 1) % WALK_FRAMES
        state.view?.draw(state.yaw, state.pitch)
      }, 55)
    },
    start(event) {
      const state = previews.get(this)
      if (state?.view) state.touch = touchPoint(event)
    },
    move(event) {
      const state = previews.get(this)
      const current = touchPoint(event)
      if (!state?.view || !state.touch || !current) return
      state.yaw = (state.yaw + (current.x - state.touch.x) * .016) % (2 * Math.PI)
      state.pitch = Math.max(-1.1, Math.min(1.1, state.pitch + (current.y - state.touch.y) * .012))
      state.touch = current
      try { state.view.draw(state.yaw, state.pitch) }
      catch (_) {
        if (!this.data.software) this.loadModel(true)
        else {
          release(state)
          this.setData({ error: '3D 模型预览失败，请重新打开预览' })
        }
      }
    },
    end() {
      const state = previews.get(this)
      if (state) state.touch = null
    }
  }
})

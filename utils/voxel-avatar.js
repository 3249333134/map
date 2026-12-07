// Order matches the six outward directions in the generation service.
const FACES = [
  [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1], [0, 0, 1]],
  [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, -1]],
  [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0], [-1, 0, 0]],
  [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 0]],
  [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0], [0, 1, 0]],
  [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1], [0, -1, 0]]
]
const TRIANGLES = [0, 1, 2, 0, 2, 3]

function validModel(model) {
  if (model?.version === 2) {
    const { size, vertices, indices, joints, hinges } = model
    return size === 36 && Array.isArray(vertices) && vertices.length >= 27 && vertices.length <= 220000
      && vertices.length % 9 === 0 && vertices.every(Number.isFinite)
      && Array.isArray(indices) && indices.length >= 3 && indices.length <= 120000 && indices.length % 3 === 0
      && indices.every(index => Number.isInteger(index) && index >= 0 && index < vertices.length / 9)
      && (model.style !== 'papercraft' || (Array.isArray(joints) && joints.length === vertices.length / 9
        && joints.every(joint => Number.isInteger(joint) && joint >= 0 && joint <= 5)))
      && (hinges === undefined || (Array.isArray(hinges) && hinges.length === 3
        && hinges.every(value => Number.isFinite(value) && value >= 0 && value <= size)))
  }
  return model?.version === 1 && model.size === 36 && Array.isArray(model.faces) && model.faces.length >= 6
    && model.faces.length <= 20000 && model.faces.every(face => Array.isArray(face) && face.length === 5
      && face.every(Number.isInteger) && face.slice(0, 3).every(value => value >= 0 && value < model.size)
      && face[3] >= 0 && face[3] < FACES.length && face[4] >= 0 && face[4] <= 0xffffff)
}

function modelVertices(model) {
  if (!validModel(model)) throw new Error('模型数据无效')
  if (model.version === 2) {
    const buffer = new Float32Array(model.indices.length * 9)
    for (const [i, index] of model.indices.entries()) {
      const source = index * 9
      for (let channel = 0; channel < 9; channel++) {
        buffer[i * 9 + channel] = model.vertices[source + channel] - (channel < 3 ? model.size / 2 : 0)
      }
    }
    return buffer
  }
  const vertices = new Float32Array(model.faces.length * 54)
  let offset = 0
  for (const [x, y, z, direction, color] of model.faces) {
    const corners = FACES[direction]
    const rgb = [(color >> 16) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255]
    for (const corner of TRIANGLES) {
      const [dx, dy, dz] = corners[corner]
      vertices.set([x + dx - 18, y + dy - 18, z + dz - 18, ...corners[4], ...rgb], offset)
      offset += 9
    }
  }
  return vertices
}

function createRenderer(canvas, width, height, model) {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: model.version === 2, preserveDrawingBuffer: true })
  if (!gl) throw new Error('当前设备无法预览 3D 模型')
  const vertices = modelVertices(model)
  const program = gl.createProgram()
  function attach(type, source) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader)
      throw new Error('无法渲染 3D 模型')
    }
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  try {
    attach(gl.VERTEX_SHADER, `
      attribute vec3 position;
      attribute vec3 normal;
      attribute vec3 color;
      uniform vec2 camera;
      uniform vec2 viewportScale;
      varying vec3 shade;
      vec3 orbit(vec3 p) {
        float c = cos(camera.x), s = sin(camera.x);
        vec3 q = vec3(c*p.x+s*p.z, p.y, -s*p.x+c*p.z);
        c = cos(camera.y); s = sin(camera.y);
        return vec3(q.x, c*q.y-s*q.z, s*q.y+c*q.z);
      }
      void main() {
        vec3 p = orbit(position);
        gl_Position = vec4(p.xy * viewportScale, -p.z / 48.0, 1.0);
        float light = max(0.0, dot(orbit(normal), normalize(vec3(-0.4, 0.9, 0.7))));
        shade = color * (${model.version === 2 ? '0.82 + light * 0.18' : '0.65 + light * 0.35'});
      }`)
    attach(gl.FRAGMENT_SHADER, 'precision mediump float; varying vec3 shade; void main(){gl_FragColor=vec4(shade,1.0);}')
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('无法渲染 3D 模型')
  } catch (error) {
    gl.deleteProgram(program)
    throw error
  }
  gl.useProgram(program)
  const buffer = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW)
  for (const [index, name] of ['position', 'normal', 'color'].entries()) {
    const slot = gl.getAttribLocation(program, name)
    gl.enableVertexAttribArray(slot)
    gl.vertexAttribPointer(slot, 3, gl.FLOAT, false, 36, index * 12)
  }
  const scale = Math.min(width, height) / 28
  gl.uniform2f(gl.getUniformLocation(program, 'viewportScale'), scale / width, scale / height)
  const camera = gl.getUniformLocation(program, 'camera')
  gl.viewport(0, 0, canvas.width, canvas.height)
  gl.enable(gl.DEPTH_TEST)
  gl.clearColor(0, 0, 0, 0)
  return {
    draw(yaw, pitch) {
      gl.uniform2f(camera, yaw, pitch)
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 9)
    },
    dispose() {
      gl.deleteBuffer(buffer)
      gl.deleteProgram(program)
    }
  }
}

module.exports = { FACES, validModel, modelVertices, createRenderer }

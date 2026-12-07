#!/usr/bin/env python3
"""StyleFlow2Cartoon 本地形象生成服务。

算法来自 https://github.com/csnowhermit/styleflow2cartoon：
StyleGAN2(FFHQ) 生成人脸 -> StyleFlow 按 8 个语义属性/光照编辑潜在空间
-> AnimeGANv3(Ghibli) 渲染成二次元形象。

小程序无法直接跑 PyTorch，因此由本脚本提供本地 HTTP 接口：

    python3 server/generate_server.py --port 8765

    GET /health                服务与可调参数
    GET /preset?seed=3         该种子的默认属性值
    GET /generate?seed=3&...   返回 PNG 形象
"""

import argparse
import base64
import hashlib
import io
import json
import os
import pickle
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ACTION_FRAMES = {
    'walk': 'left foot forward, passing pose, right foot forward, opposite passing pose',
    'highFive': 'hand down ready, hand lifting, open palm held up for a high five, hand lowering',
    'idle': 'neutral standing, gentle inhale, blink, return to neutral',
    'attack': 'fantasy game attack windup, stylized swing, follow-through, return to ready',
}
MAP_FACINGS = ('front', 'back', 'left', 'right')


def split_action_sheet(data, grid, map_pitch=None, action=None):
    from PIL import Image, ImageDraw
    from avatar_sheet import clean_frame, frame_rectangles, transparent_sheet
    sheet = Image.open(io.BytesIO(data))
    width, height = sheet.size
    if min(width, height) < grid * 64 or abs(width - height) > min(width, height) * 0.05:
        raise ValueError('动作图集尺寸不正确，请重新生成')
    sheet = transparent_sheet(sheet)
    alpha = sheet.getchannel('A').point(lambda value: 255 if value >= 32 else 0)
    poses = []
    for index, bounds in enumerate(frame_rectangles(alpha, grid)):
        group = tuple(ACTION_FRAMES)[index // grid] if action == 'all' else action
        frame, subject = clean_frame(sheet.crop(bounds), keep_effects=group in ('attack', 'highFive'))
        left, top, right, bottom = frame.getbbox()
        center = (subject[0] + subject[2]) / 2
        poses.append((frame.crop((left, top, right, bottom)), center - left, subject[3] - top))
    if action == 'model' and min(pose.height for pose, _, _ in poses) < max(pose.height for pose, _, _ in poses) * .7:
        raise ValueError('四个模型视图的角色高度差异过大，请重新生成')
    canvas_width, canvas_height = (512, 512) if grid == 1 else (176, 208)
    max_width, max_height = (448, 464) if grid == 1 else (144, 176)
    extent_x = max(max(center, pose.width - center) for pose, center, _ in poses)
    above = max(sole for _, _, sole in poses)
    below = max(pose.height - sole for pose, _, sole in poses)
    scale = min(max_width / (2 * extent_x), max_height / (above + below))
    if not map_pitch:
        scale = min(1, scale)
    frames = []
    for pose, center, sole in poses:
        pose = pose.resize((max(1, round(pose.width * scale)), max(1, round(pose.height * scale))),
                           Image.Resampling.NEAREST)
        canvas = Image.new('RGBA', (canvas_width, canvas_height))
        bottom_margin = 24 if grid == 1 else 8 if action == 'model' else 6 if map_pitch else 0
        if map_pitch:
            ImageDraw.Draw(canvas).ellipse((45, 190, 131, 207), fill=(22, 27, 21, 54))
        canvas.alpha_composite(pose, (int(canvas_width / 2 - center * scale),
                                    canvas_height - round(below * scale) - round(sole * scale) - bottom_margin))
        output = io.BytesIO()
        canvas.save(output, format='PNG', optimize=True)
        frames.append(base64.b64encode(output.getvalue()).decode('ascii'))
    return frames


def map_view_reference(frames):
    from PIL import Image
    sheet = Image.new('RGBA', (352, 416))
    for index, frame in enumerate(frames):
        with Image.open(io.BytesIO(base64.b64decode(frame))) as image:
            sprite = image.resize((88, 104), Image.Resampling.NEAREST)
        sheet.alpha_composite(sprite, ((index % 4) * 88, (index // 4) * 104))
    output = io.BytesIO()
    sheet.save(output, format='PNG', optimize=True)
    return 'data:image/png;base64,' + base64.b64encode(output.getvalue()).decode('ascii')


def preview_palette(reference, fallback):
    from PIL import Image, ImageOps
    for encoded in (reference.partition(',')[2], fallback):
        if not encoded:
            continue
        try:
            with Image.open(io.BytesIO(base64.b64decode(encoded, validate=True))) as source:
                image = ImageOps.exif_transpose(source).convert('RGBA')
                w, h = image.size
                image = image.crop((w // 4, h // 8, w - w // 4, h - h // 8))
                image.thumbnail((48, 48))
                bins = {}
                for r, g, b, alpha in image.getdata():
                    chroma = max(r, g, b) - min(r, g, b)
                    if alpha < 192 or chroma < 24 or max(r, g, b) < 54:
                        continue
                    # Favor visible costume or lighting colors over pale skin and white margins.
                    key = (r // 40, g // 40, b // 40)
                    weight = min(90, chroma) * (.4 if r > g > b and r - g < 48 else 1)
                    count, red, green, blue = bins.get(key, (0, 0, 0, 0))
                    bins[key] = count + weight, red + r * weight, green + g * weight, blue + b * weight
                if bins:
                    weight, *channels = max(bins.values())
                    return [round(channel / weight) for channel in channels]
        except (OSError, ValueError, Image.DecompressionBombError):
            continue
    return []


def reconstruct_voxel_avatar(frames, size=36, surface_source=False, texture_scale=1):
    """Intersect four orthographic silhouettes into a small colored 3D volume."""
    from PIL import Image
    views = []
    textures = []
    for frame in frames:
        with Image.open(io.BytesIO(base64.b64decode(frame))) as image:
            # Retain each view's own width, and register all faces by their feet and height.
            rgba = image.convert('RGBA')
            rgba = rgba.crop(rgba.getchannel('A').getbbox())
            width = min(size, max(1, round(rgba.width * size / rgba.height)))
            original = rgba
            rgba = original.resize((width, size), Image.Resampling.NEAREST)
            # Register by stance rather than the hair or costume bounding box.
            ground = rgba.getchannel('A').crop((0, size * 5 // 6, width, size)).getbbox()
            left = (size - width) // 2 if ground is None else round((size - ground[0] - ground[2]) / 2)
            left = max(0, min(size - width, left))
            square = Image.new('RGBA', (size, size))
            square.alpha_composite(rgba, (left, 0))
            views.append(square.load())
            if surface_source and texture_scale > 1:
                texture_size = size * texture_scale
                texture = Image.new('RGBA', (texture_size, texture_size))
                texture.alpha_composite(original.resize((width * texture_scale, texture_size),
                                        Image.Resampling.LANCZOS), (left * texture_scale, 0))
                textures.append(texture.load())
    front, back, left, right = views
    points = {}
    last = size - 1
    for y in range(size):
        for x in range(size):
            f, b = front[x, y], back[last - x, y]
            if min(f[3], b[3]) < 128:
                continue
            for z in range(size):
                l, r = left[last - z, y], right[z, y]
                if min(l[3], r[3]) >= 128:
                    points[x, last - y, z] = (f, b, l, r)
    if len(points) < 160:
        raise ValueError('多视角图集无法合成完整模型，请重新生成')
    # Rejoin thin gaps between vertically aligned slices before making the surface.
    for (x, y, z), colors in list(points.items()):
        if (x, y + 1, z) not in points and (x, y + 2, z) in points:
            points[x, y + 1, z] = colors
    if surface_source:
        maps = []
        texture_size = size * texture_scale
        for view in textures or views:
            pixels = []
            for y in range(texture_size):
                for x in range(texture_size):
                    r, g, b, alpha = view[x, y]
                    pixels.append((r << 16) | (g << 8) | b if alpha >= 128 else -1)
            maps.append(pixels)
        return {'size': size, 'solid': [coord for point in points for coord in point], 'maps': maps,
                'textureSize': texture_size}
    # An exposed face keeps the corresponding orthographic view's color.
    directions = ((0, 0, 1), (0, 0, -1), (-1, 0, 0), (1, 0, 0), (0, 1, 0), (0, -1, 0))
    faces = []
    for (x, y, z), colors in points.items():
        for index, (dx, dy, dz) in enumerate(directions):
            if (x + dx, y + dy, z + dz) not in points:
                red, green, blue, _ = colors[index % 4]
                faces.append([x, y, z, index, (red << 16) | (green << 8) | blue])
    if len(faces) > 20000 and size == 36:
        raise ValueError('模型复杂度过高，请重新生成')
    return {'version': 1, 'size': size, 'faces': faces}


def build_forma_avatar(frames):
    volume = reconstruct_voxel_avatar(frames, size=64, surface_source=True)
    try:
        result = subprocess.run(['node', os.path.join(BASE_DIR, 'forma-avatar', 'build.mjs')],
                                input=json.dumps(volume), capture_output=True, text=True, timeout=25, check=True)
        return json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError) as error:
        raise RuntimeError('Forma 建模服务无法生成此模型，请检查本机依赖或重新生成参考图') from error


def find_blender():
    configured = os.environ.get('BLENDER_EXECUTABLE', '').strip()
    if configured:
        return shutil.which(configured)
    executable = shutil.which('blender')
    if executable:
        return executable
    portable = Path(BASE_DIR).parent / '.local' / 'blender'
    folders = sorted(portable.glob('blender-*'), reverse=True)
    if os.name == 'nt':
        installed = Path(os.environ.get('ProgramFiles', 'C:/Program Files')) / 'Blender Foundation'
        folders.extend(sorted(installed.glob('Blender *'), reverse=True))
    for folder in folders:
        binary = folder / ('blender.exe' if os.name == 'nt' else 'blender')
        if binary.is_file():
            return str(binary)
    return None


def build_blender_avatar(frames, executable):
    from avatar_color import vivid_mesh
    volume = reconstruct_voxel_avatar(frames, size=64, surface_source=True, texture_scale=2)
    script = Path(BASE_DIR) / 'blender-avatar' / 'build.py'
    try:
        with tempfile.TemporaryDirectory(prefix='map-blender-') as directory:
            source = Path(directory) / 'volume.json'
            output = Path(directory) / 'model.json'
            source.write_text(json.dumps(volume), encoding='utf-8')
            subprocess.run([executable, '--background', '--factory-startup', '--disable-autoexec',
                            '--python-exit-code', '1', '--python', str(script), '--',
                            str(source), str(output)], capture_output=True, timeout=45, check=True)
            model = json.loads(output.read_text(encoding='utf-8'))
            vertices, indices = model.get('vertices', []), model.get('indices', [])
            if (model.get('version') != 2 or model.get('engine') != 'blender'
                    or not 27 <= len(vertices) <= 220000 or len(vertices) % 9
                    or not 3 <= len(indices) <= 120000 or len(indices) % 3):
                raise ValueError('Invalid Blender mesh')
            return vivid_mesh(model)
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        log = getattr(error, 'stderr', None) or getattr(error, 'stdout', None)
        if log:
            sys.stderr.write(log.decode('utf-8', errors='replace')[-1600:] + '\n')
        raise RuntimeError('Blender 建模失败，请检查本机 Blender 或重新生成参考图') from error


def matching_avatar_directory(reference):
    directory = Path(BASE_DIR).parent / '.local' / 'three-avatar-candidate'
    try:
        digest = hashlib.sha256(base64.b64decode(reference.split(',', 1)[1], validate=True)).hexdigest()
        if digest == (directory / 'reference.sha256').read_text(encoding='ascii').strip():
            return directory
    except (OSError, ValueError, IndexError):
        pass
    return None


def prepared_three_avatar(reference, model_kind='mesh'):
    directory = matching_avatar_directory(reference)
    if not directory:
        return None
    try:
        filename = {'papercraft': 'papercraft-model.json', 'blender': 'blender-vivid-model.json'}.get(model_kind, 'forma-model.json')
        model = json.loads((directory / filename).read_text(encoding='utf-8'))
        if model.get('version') != 2:
            return None
        if (model.get('style') == 'papercraft') != (model_kind == 'papercraft'):
            return None
        portrait_path = directory / ('rounded-portrait.png' if model_kind == 'mesh' and model.get('surfaceRevision') else 'portrait.png')
        portrait = base64.b64encode(portrait_path.read_bytes()).decode('ascii')
        return {'ok': True, 'model': model, 'baseImage': portrait}
    except (OSError, ValueError, IndexError):
        return None
from urllib.parse import parse_qs, urlparse

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
os.chdir(BASE_DIR)
sys.path.insert(0, BASE_DIR)


def load_service_env():
    """Load local service secrets without adding them to source or client bundles."""
    env_file = os.path.join(BASE_DIR, '..', '.env.local')
    if not os.path.isfile(env_file):
        return
    with open(env_file, 'r', encoding='utf-8') as handle:
        for raw_line in handle:
            line = raw_line.strip()
            if not line or line.startswith('#') or '=' not in line:
                continue
            key, value = line.split('=', 1)
            key, value = key.strip(), value.strip().strip('"').strip("'")
            if key in ('AGNES_API_KEY', 'AGNES_BASE_URL', 'BLENDER_EXECUTABLE') and key not in os.environ:
                os.environ[key] = value

np = None
ort = None
torch = None
Image = None
legacy = None
cnf = None


def load_local_dependencies():
    """Load the optional, heavyweight local model only when it is requested."""
    global np, ort, torch, Image, legacy, cnf
    import numpy as _np
    import onnxruntime as _ort
    import torch as _torch
    from PIL import Image as _Image
    import legacy as _legacy
    from module.flow import cnf as _cnf
    np, ort, torch, Image, legacy, cnf = _np, _ort, _torch, _Image, _legacy, _cnf

WEIGHTS = os.path.join(BASE_DIR, 'weights')
DATA = os.path.join(BASE_DIR, 'data')

# 与 app.py 中的 attribute_names / 取值范围保持一致
ATTRIBUTES = [
    {'key': 'gender', 'label': '性别', 'min': 0.0, 'max': 1.0, 'step': 0.05},
    {'key': 'glasses', 'label': '眼镜', 'min': 0.0, 'max': 1.0, 'step': 0.05},
    {'key': 'yaw', 'label': '侧脸', 'min': -20.0, 'max': 20.0, 'step': 1.0},
    {'key': 'pitch', 'label': '抬头', 'min': -20.0, 'max': 20.0, 'step': 1.0},
    {'key': 'bald', 'label': '脱发', 'min': 0.0, 'max': 1.0, 'step': 0.05},
    {'key': 'beard', 'label': '胡须', 'min': 0.0, 'max': 1.0, 'step': 0.05},
    {'key': 'age', 'label': '年龄', 'min': 0.0, 'max': 65.0, 'step': 1.0},
    {'key': 'expression', 'label': '表情', 'min': 0.0, 'max': 1.0, 'step': 0.05}
]

# 对应 app.py 里的 6 个光照方向滑杆
LIGHTS = [
    {'key': 'light_lr', 'label': '左侧光'},
    {'key': 'light_rl', 'label': '右侧光'},
    {'key': 'light_du', 'label': '底部光'},
    {'key': 'light_ud', 'label': '顶部光'},
    {'key': 'light_off', 'label': '无光'},
    {'key': 'light_front', 'label': '正面光'}
]
PRESET_LIGHT_INDEX = [8, 33, 641, 547, 28, 34]
ATTRIBUTE_DEGREE = [1.5, 2.5, 1.0, 1.0, 2.0, 1.7, 0.93, 1.0]


def clamp(value, low, high):
    return max(low, min(high, value))


class StyleFlowGenerator:
    def __init__(self):
        load_local_dependencies()
        self.lock = threading.Lock()
        self.cache = {}
        started = time.time()
        self._load()
        self.boot_seconds = round(time.time() - started, 1)

    def _load(self):
        with open(os.path.join(WEIGHTS, 'ffhq.pkl'), 'rb') as handle:
            self.G = legacy.load_network_pkl(handle)['G_ema'].eval()
        self.prior = cnf(512, '512-512-512-512-512', 17, 1)
        self.prior.load_state_dict(torch.load(
            os.path.join(WEIGHTS, 'styleflow_large10k.pt'), map_location='cpu'))
        self.prior.eval()

        options = ort.SessionOptions()
        options.intra_op_num_threads = max(1, (os.cpu_count() or 2) - 1)
        self.anime = ort.InferenceSession(
            os.path.join(WEIGHTS, 'animeganv3_ghibli_c1.onnx'),
            sess_options=options,
            providers=['CPUExecutionProvider'])
        self.anime_input = self.anime.get_inputs()[0].name
        self.anime_output = self.anime.get_outputs()[0].name

        with open(os.path.join(DATA, 'sg2latents.pickle'), 'rb') as handle:
            raw = pickle.load(handle)
        self.all_w = np.array(raw['Latent'], dtype=np.float32)
        self.all_attr = np.load(os.path.join(DATA, 'attributes.npy')).astype(np.float32)
        self.all_light = np.load(os.path.join(DATA, 'light.npy')).astype(np.float32)
        self.pre_lighting = [
            torch.from_numpy(self.all_light[index]).float() for index in PRESET_LIGHT_INDEX
        ]
        self.seed_count = len(self.all_w)

    def _flow_w_to_z(self, w, attributes, lighting):
        w = torch.Tensor(w)
        att = torch.from_numpy(np.asarray(attributes, dtype=np.float32)).unsqueeze(0).unsqueeze(-1).unsqueeze(-1)
        light = torch.Tensor(lighting)
        features = torch.cat([light, att], dim=1).clone().detach()
        zero_padding = torch.zeros(1, 18, 1)
        return self.prior(w, features, zero_padding)[0].clone().detach()

    def _flow_z_to_w(self, z, attributes, lighting):
        att = torch.Tensor(np.asarray(attributes, dtype=np.float32)).unsqueeze(0).unsqueeze(-1).unsqueeze(-1)
        light = torch.Tensor(lighting)
        features = torch.cat([light, att], dim=1).clone().detach()
        zero_padding = torch.zeros(1, 18, 1)
        return self.prior(z, features, zero_padding, True)[0].clone().detach()

    def _synthesis(self, w):
        image = self.G.synthesis(torch.Tensor(w), noise_mode='const', force_fp32=True)
        image = (image.permute(0, 2, 3, 1) * 127.5 + 128).clamp(0, 255).to(torch.uint8)
        return image[0].cpu().numpy().copy()

    def _cartoon(self, rgb):
        # AnimeGANv3 输入输出都是 NHWC：输入 0..1，输出 -1..1
        face = Image.fromarray(rgb).resize((512, 512), Image.LANCZOS)
        face = np.asarray(face).astype(np.float32) / 255.0
        out = self.anime.run(None, {self.anime_input: face[None]})[0][0]
        out = np.clip((out + 1.0) / 2.0, 0.0, 1.0)
        return (out * 255).astype(np.uint8)

    def _resize(self, image, size):
        tensor = torch.from_numpy(image).permute(2, 0, 1).unsqueeze(0).float()
        tensor = torch.nn.functional.interpolate(tensor, size=(size, size), mode='bicubic', align_corners=False)
        return tensor.clamp(0, 255).to(torch.uint8).permute(0, 2, 3, 1).numpy()[0]

    def preset(self, seed):
        index = self._index(seed)
        attributes = [round(float(value), 2) for value in self.all_attr[index].ravel()]
        base = self.all_light[index].ravel()
        return {
            'seed': seed,
            'index': int(index),
            'attributes': dict(zip([item['key'] for item in ATTRIBUTES], attributes)),
            'lights': {item['key']: 0 for item in LIGHTS},
            'baseLight': [round(float(value), 3) for value in base]
        }

    def _index(self, seed):
        return int(abs(seed)) % self.seed_count

    def generate(self, seed, attributes, lights, cartoon=True, size=512):
        index = self._index(seed)
        keys = [item['key'] for item in ATTRIBUTES]
        values = []
        for spec, key in zip(ATTRIBUTES, keys):
            raw = attributes.get(key)
            raw = float(raw) if raw is not None else float(self.all_attr[index].ravel()[keys.index(key)])
            values.append(clamp(raw, spec['min'], spec['max']))

        base_attr = self.all_attr[index].ravel().astype(np.float32)
        target = np.array([
            clamp(base_attr[i] + ATTRIBUTE_DEGREE[i] * (values[i] - base_attr[i]), ATTRIBUTES[i]['min'], ATTRIBUTES[i]['max'])
            for i in range(len(ATTRIBUTES))
        ], dtype=np.float32)

        base_light = self.all_light[index]
        lighting = torch.Tensor(base_light).float()
        for spec, preset in zip(LIGHTS, self.pre_lighting):
            magnitude = clamp(float(lights.get(spec['key'], 0) or 0), 0.0, 1.0)
            if magnitude > 0:
                lighting = lighting + magnitude * (preset - torch.Tensor(base_light).float())

        cache_key = (index, tuple(round(float(v), 2) for v in target),
                     tuple(round(float(lighting.ravel()[i]), 2) for i in range(lighting.numel())),
                     bool(cartoon), int(size))
        if cache_key in self.cache:
            return self.cache[cache_key]

        z = self._flow_w_to_z(self.all_w[index], base_attr, base_light)
        w = self._flow_z_to_w(z, target, lighting)
        photo = self._synthesis(w)
        image = self._cartoon(photo) if cartoon else photo
        if image.shape[0] != size:
            image = self._resize(image, size)

        buffer = io.BytesIO()
        Image.fromarray(image).save(buffer, format='PNG')
        data = buffer.getvalue()
        if len(self.cache) > 48:
            self.cache.clear()
        self.cache[cache_key] = data
        return data


GENERATOR = None
BOOT_LOCK = threading.Lock()


def get_generator():
    global GENERATOR
    with BOOT_LOCK:
        if GENERATOR is None:
            GENERATOR = StyleFlowGenerator()
        return GENERATOR


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        sys.stderr.write('%s - %s\n' % (self.address_string(), fmt % args))

    def _send(self, status, body, content_type):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def _json(self, status, payload):
        self._send(status, json.dumps(payload, ensure_ascii=False).encode('utf-8'), 'application/json; charset=utf-8')

    def do_POST(self):
        if urlparse(self.path).path != '/generate-anime':
            self._json(404, {'ok': False, 'error': 'unknown path'})
            return
        api_key = os.environ.get('AGNES_API_KEY', '').strip()
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if length < 1 or length > 8 * 1024 * 1024:
                self._json(400, {'ok': False, 'error': '请求内容无效'})
                return
            payload = json.loads(self.rfile.read(length).decode('utf-8'))
            franchise = str(payload.get('franchise', '')).strip()[:60]
            character = str(payload.get('character', '')).strip()[:60]
            style = str(payload.get('style', 'fantasy'))
            detail = str(payload.get('prompt', '')).strip()[:180]
            reference = str(payload.get('reference', '')).strip()
            action = payload.get('action')
            model_kind = payload.get('modelKind')
            blender = None
            if action == 'referenceViews':
                directory = matching_avatar_directory(reference)
                if not directory:
                    self._json(422, {'ok': False, 'error': '这条形象没有对应的清晰四视角原图'})
                    return
                from reference_avatar import build_reference_views
                try:
                    views = build_reference_views(directory / 'round-views.json', MAP_FACINGS)
                except (OSError, ValueError):
                    self._json(422, {'ok': False, 'error': '清晰四视角原图缺失或损坏'})
                    return
                self._json(200, {'ok': True, 'mapViews': views})
                return
            if action == 'model' and model_kind == 'papercraft':
                prepared = prepared_three_avatar(reference, 'papercraft')
                if not prepared:
                    self._json(422, {'ok': False, 'error': '当前参考图没有对应的折纸模型，请使用已确认的形象图'})
                    return
                self._json(200, prepared)
                return
            if action == 'model' and payload.get('reusePrepared') is True and reference.startswith('data:image/'):
                prepared = prepared_three_avatar(reference, 'blender' if model_kind == 'blender' else 'mesh')
                previous_resolution = payload.get('preparedAfterResolution')
                if not isinstance(previous_resolution, int):
                    previous_resolution = 0
                previous_surface = payload.get('preparedAfterSurface')
                if not isinstance(previous_surface, int):
                    previous_surface = 0
                engine = 'blender' if model_kind == 'blender' else 'forma'
                if prepared and prepared['model'].get('engine') == engine and (
                    prepared['model'].get('surfaceRevision', 0), prepared['model'].get('resolution', 36)
                ) > (previous_surface, previous_resolution):
                    self._json(200, prepared)
                    return
            if action == 'model' and model_kind == 'blender':
                blender = find_blender()
                if not blender:
                    self._json(503, {'ok': False, 'error': '生成服务未找到 Blender。请安装 Blender 4.5 或配置 BLENDER_EXECUTABLE。'})
                    return
            if not api_key:
                self._json(503, {'ok': False, 'error': '尚未配置 AGNES_API_KEY。请检查项目根目录的 .env.local。'})
                return
            if action is not None and (not isinstance(action, str) or action not in ('base', 'base2d', 'model', 'all', 'mapViews', *ACTION_FRAMES)):
                self._json(400, {'ok': False, 'error': '动作类型无效'})
                return
            map_action, map_pitch = payload.get('mapAction'), payload.get('pitch')
            view_reference = payload.get('viewReference')
            if action == 'mapViews' and (map_action not in ('idle', 'walk') or map_pitch not in ('low', 'high', 'shared') or not reference):
                self._json(400, {'ok': False, 'error': '地图视角需要已确认的形象图、倾角和动作'})
                return
            if action == 'mapViews' and map_pitch == 'high' and (
                    not isinstance(view_reference, str)
                    or not view_reference.startswith('data:image/png;base64,iVBORw0KGgo')
                    or len(view_reference) > 1024 * 1024):
                self._json(400, {'ok': False, 'error': '缺少对应的低视角图集，请重新生成地图视角'})
                return
            if action == 'base2d' and not reference:
                self._json(400, {'ok': False, 'error': '生成 2D 展示需要原始立体形象图'})
                return
            grid = {'base': 1, 'base2d': 1, 'all': 4, 'mapViews': 4}.get(action, 2)
            size = '2K' if grid == 4 or action == 'model' else '1K'
            style_guides = {
                'adventure': 'Use a bold, joyful pirate-adventure shonen manga aesthetic, with a recognizable hat/costume silhouette and saturated colors.',
                'mecha': 'Use a dramatic retro-futurist biomechanical mecha anime aesthetic, with a restrained palette, plugsuit-inspired costume shapes and sharp contrast.',
                'fantasy': 'Use a polished open-world fantasy RPG anime aesthetic, with ornate travel clothes, elemental ornaments and luminous colors.'
            }
            if style not in style_guides:
                self._json(400, {'ok': False, 'error': '请选择有效的像素角色风格'})
                return
            prompt = ('Create a polished anime pixel-art chibi game sprite sheet for a mini-program map avatar. '
                      f'The square canvas must contain exactly a {grid} by {grid} grid of equal cells, with one full-body character centered in each cell. '
                      'All cells show the SAME character, outfit, palette, proportions and scale, with clean clear gutters and no labels. '
                      'Large expressive anime eyes, oversized head, tiny body, '
                      'crisp chunky pixel clusters, limited palette, transparent or pure white background, no scenery, no text, no watermark. '
                      'Keep the character entirely inside each cell with empty margins and the feet near a consistent baseline. ' + style_guides[style])
            if action == 'base':
                prompt = ('Create a square reference illustration of one full-body anime pixel-art chibi character, '
                          'in a neutral standing pose, facing slightly to the right. Show the complete hair, clothing '
                          'and shoes, with ample blank margins on all sides. Use visible top and side planes on the hair, '
                          'shoulders and shoes, with soft volumetric shading in crisp pixel clusters. Use transparent or pure '
                          'white background, no scenery, no text, and no additional figures. ' + style_guides[style])
            elif action == 'base2d':
                prompt = ('Redraw the supplied full-body pixel character as a flat 2D pixel sprite. Match its face, '
                          'outfit, asymmetric accessories, colors, silhouette, pose, scale and framing. '
                          'Use flat color clusters and hard pixel edges with minimal shading. Keep the entire figure '
                          'on a transparent or pure white background with ample margins, no scenery, ground or text.')
            elif action == 'model':
                prompt = ('Create a sharp high-resolution 2 by 2 orthographic turnaround of one full-body rounded 3D chibi character. '
                          'Top left FRONT looking straight at the camera, top right BACK directly away, bottom left LEFT '
                          'profile looking left, bottom right RIGHT profile looking right. Neutral standing pose, '
                          'identical proportions, pose, palette, and foot baseline in all four cells, generous margins. '
                          'Keep visible facial features, crisp bangs, narrow trim and small accessories readable. '
                          'Use rich true-to-reference local colors, clear red and gold accents when present, and neutral diffuse light. '
                          'Exclude bloom, cinematic color cast, grain, blur, coarse pixelation and the reference background. '
                          'No perspective tilt, floor shadow, text, borders or scenery. Pure white or transparent background. ' + style_guides[style])
                if blender:
                    if reference:
                        prompt = prompt.removesuffix(' ' + style_guides[style])
                    prompt += (' Keep the uploaded reference as the source of identity. Preserve the exact fringe and hair tie position, '
                               'expressive eyes, asymmetric ornaments, garment construction, and the original positions of color blocks. '
                               'Keep simple outfits simple. Do not invent gold trim, armor, patterns, jewelry, or extra hair accessories. '
                               'Use vibrant high-saturation hair, cloth and accessories with clean color separation, natural warm skin, '
                               'neutral whites and crisp shadows. Use consistent local colors under identical neutral light in all views. '
                               'Use a big round head, short limbs and a gentle expression. Keep the hands separated from the torso '
                               'and show the gap between the feet in front and rear views.')
            elif action == 'all':
                prompt += ' Rows from top to bottom, frames left to right: ' + '; '.join(
                    f'row {index}: {poses}' for index, poses in enumerate(ACTION_FRAMES.values(), start=1)) + '.'
            elif action == 'mapViews':
                camera = ('a subtle 20 degree downward view, keeping the eyes and clothes fully readable and revealing only a little more crown and shoulders'
                          if map_pitch == 'high' else 'a low camera about 10 degrees above the horizon')
                if map_pitch == 'shared':
                    camera = ('a fixed slightly elevated camera with rounded three-dimensional pixel-art volumes, '
                              'visible top and side planes on hair and shoulders, and a readable face')
                prompt += (' Fixed camera: ' + camera + '. Rows top to bottom: front facing camera, back facing away, '
                           'profile facing screen left, profile facing screen right. In every row the four columns show '
                           + ACTION_FRAMES[map_action] + '. Keep each pose on a consistent foot baseline. '
                           'Keep asymmetrical accessories on their original anatomical side. Do not mirror the reference. '
                           'Do not draw a shadow or ground; those will be added separately.')
                if map_pitch == 'high':
                    prompt += (' The first reference is the character identity; the second reference shows the matching low-angle poses. '
                               'Match every cell to its counterpart, including expression, body height, foot placement, colors and costume details. '
                               'Change only the small camera angle difference and keep the same full-body silhouette.')
            elif action:
                prompt += ' Four frames in reading order: ' + ACTION_FRAMES[action] + '.'
                if detail:
                    prompt += ' Apply the extra details to the motion only. Keep the reference character identity, costume and palette.'
            else:
                prompt += ' Frames in reading order: idle standing, walk step A, walk step B, cheerful wave.'
            if franchise or character:
                prompt += ' Character reference: ' + ' / '.join(value for value in (franchise, character) if value) + '. Match the recognizable costume, hair and color cues.'
            if detail:
                prompt += ' Extra details: ' + detail + '.'
            stronger_chibi = action in ('base', 'model') or (action == 'mapViews' and map_pitch == 'shared')
            if stronger_chibi:
                prompt += (' Use a strongly super-deformed chibi silhouette for a tiny map icon: about 2.2 heads tall, '
                           'a broad rounded head and large readable eyes, a compact torso, short legs and chunky shoes. '
                           'Show rounded volumes using a soft upper-left highlight and clear side-plane shadows, '
                           'with readable blocks of color and a clear outline at 48 pixels.')
            if reference:
                if not reference.startswith('data:image/') or len(reference) > 7 * 1024 * 1024:
                    self._json(400, {'ok': False, 'error': '参考图片格式或大小不正确'})
                    return
                prompt += (' Preserve the supplied character identity, facial features, hairstyle, outfit, accessories '
                           'and palette.')
                prompt += (' Use the requested chibi proportions for the map icon.' if stronger_chibi
                           else ' Preserve the original body proportions.')
                if action == 'mapViews':
                    prompt += ' Change only camera pitch, facing, and the requested animation pose.'
                elif action in ('all', *ACTION_FRAMES):
                    prompt += ' Retain the reference’s rounded pixel-art volumes and top and side shading. Change only motion and expression.'
                elif action == 'base2d':
                    prompt += ' Change only the shading into a flat 2D pixel style.'
            extra_body = {'ratio': '1:1', 'response_format': 'b64_json'}
            if reference:
                extra_body['image'] = [reference]
                if action == 'mapViews' and map_pitch == 'high':
                    extra_body['image'].append(view_reference)
            request_body = json.dumps({
                'model': 'agnes-image-2.5-flash',
                'prompt': prompt,
                'size': size,
                'n': 1,
                'return_base64': True,
                'extra_body': extra_body
            }).encode('utf-8')
            base_url = os.environ.get('AGNES_BASE_URL', 'https://apihub.agnes-ai.com/v1').rstrip('/')
            request = urllib.request.Request(
                base_url + '/images/generations', data=request_body,
                headers={'Authorization': 'Bearer ' + api_key, 'Content-Type': 'application/json'}, method='POST')
            with urllib.request.urlopen(request, timeout=180) as response:
                result = json.loads(response.read().decode('utf-8'))
            image = result.get('data', [{}])[0]
            if image.get('b64_json'):
                data = base64.b64decode(image['b64_json'])
            elif image.get('url'):
                with urllib.request.urlopen(image['url'], timeout=60) as response:
                    data = response.read()
            else:
                raise RuntimeError('图像服务没有返回图片，请稍后重试')
            try:
                frames = split_action_sheet(data, grid, map_pitch if action == 'mapViews' else None, action)
            except (ValueError, OSError) as error:
                self._json(422, {'ok': False, 'error': str(error) if isinstance(error, ValueError) else '动作图集无法读取，请重新生成'})
                return
            if action:
                if action in ('base', 'base2d'):
                    self._json(200, {'ok': True, 'baseImage': frames[0]})
                    return
                if action == 'model':
                    try:
                        model = build_blender_avatar(frames, blender) if blender else build_forma_avatar(frames)
                    except ValueError as error:
                        self._json(422, {'ok': False, 'error': str(error)})
                        return
                    except RuntimeError as error:
                        self._json(503, {'ok': False, 'error': str(error)})
                        return
                    self._json(200, {'ok': True, 'model': model, 'baseImage': frames[0],
                                     'previewPalette': preview_palette(reference, frames[0])})
                    return
                if action == 'mapViews':
                    saved_pitch = 'high' if map_pitch == 'shared' else map_pitch
                    views = {f'{map_action}-{saved_pitch}-{facing}': frames[index * 4:(index + 1) * 4]
                             for index, facing in enumerate(MAP_FACINGS)}
                    result = {'ok': True, 'mapViews': views}
                    if map_pitch == 'low':
                        result['viewReference'] = map_view_reference(frames)
                    self._json(200, result)
                    return
                actions = ({key: frames[index * 4:(index + 1) * 4] for index, key in enumerate(ACTION_FRAMES)}
                           if action == 'all' else {action: frames})
                self._json(200, {'ok': True, 'actions': actions})
                return
            self._json(200, {'ok': True, 'frames': frames})
        except urllib.error.HTTPError as error:
            body = error.read().decode('utf-8', errors='replace')
            sys.stderr.write('image API error %s: %s\n' % (error.code, body[:1000]))
            message = '图像服务请求失败，请检查 API 配置和额度'
            try:
                message = json.loads(body).get('error', {}).get('message') or message
            except (ValueError, AttributeError):
                pass
            self._json(502, {'ok': False, 'error': message[:240]})
        except Exception as error:  # noqa: BLE001
            self._json(500, {'ok': False, 'error': str(error)[:240]})

    def do_GET(self):
        parsed = urlparse(self.path)
        query = {key: value[-1] for key, value in parse_qs(parsed.query).items()}
        try:
            if parsed.path == '/health':
                if os.environ.get('AGNES_API_KEY', '').strip():
                    self._json(200, {'ok': True, 'ready': True, 'mode': 'agnes', 'actions': list(ACTION_FRAMES),
                                     'baseImage': True, 'baseImage2d': True, 'voxelModel': True})
                    return
                generator = get_generator()
                self._json(200, {
                    'ok': True,
                    'ready': True,
                    'seeds': generator.seed_count,
                    'attributes': ATTRIBUTES,
                    'lights': LIGHTS,
                    'bootSeconds': generator.boot_seconds
                })
                return
            if parsed.path == '/preset':
                seed = int(query.get('seed', '0'))
                self._json(200, get_generator().preset(seed))
                return
            if parsed.path == '/generate':
                seed = int(query.get('seed', '0'))
                attributes = {item['key']: query[item['key']] for item in ATTRIBUTES if item['key'] in query}
                lights = {item['key']: query[item['key']] for item in LIGHTS if item['key'] in query}
                cartoon = query.get('cartoon', '1') not in ('0', 'false')
                size = int(query.get('size', '512'))
                started = time.time()
                data = get_generator().generate(seed, attributes, lights, cartoon, size)
                sys.stderr.write('generate seed=%s %.1fs %dKB\n' % (seed, time.time() - started, len(data) // 1024))
                self._send(200, data, 'image/png')
                return
            self._json(404, {'ok': False, 'error': 'unknown path'})
        except Exception as error:  # noqa: BLE001
            self._json(500, {'ok': False, 'error': str(error)})


def main():
    load_service_env()
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--host', default='127.0.0.1')
    args = parser.parse_args()
    if os.environ.get('AGNES_API_KEY', '').strip():
        print('使用 Agnes AI 云端动漫图像生成 API（轻量模式）。')
    else:
        load_local_dependencies()
        torch.set_grad_enabled(False)
        print('加载本地人像模型中（首次大约需要 10-30 秒）...')
        get_generator()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print('形象生成服务已启动: http://%s:%d' % (args.host, args.port))
    server.serve_forever()


if __name__ == '__main__':
    main()

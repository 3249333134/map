"""Render matching low and oblique map sprites for the built-in chibi cast."""
from pathlib import Path
from PIL import Image, ImageColor, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / 'static' / 'chibi'
TARGET = ROOT / 'static' / 'chibi-views'
OUTLINE = '#262433'
SKIN = '#ffe1cf'
SHADE = '#f3bcae'
COLLAR = '#fff5e9'

PALETTES = {
    'mika': ('#b96d3d', '#e8a05d', '#354b71', '#f5cf72', '#68aee0'),
    'sora': ('#5484b4', '#80b9e8', '#384d72', '#e9f4ff', '#46b5d0'),
    'rin': ('#bd7188', '#e39aaa', '#593d67', '#fff0d0', '#8f61c6'),
    'luna': ('#65558e', '#aa91dc', '#483b68', '#f6dcff', '#9d72e4'),
    'yuki': ('#687681', '#bac9d2', '#475661', '#f4edcf', '#5a9fc7'),
    'kira': ('#b4903c', '#e5c76d', '#6a4b38', '#ffedb0', '#b45f84'),
}


def sprite(name, pitch, facing, action, frame):
    hair, light, outfit, trim, eye = PALETTES[name]
    image = Image.new('RGBA', (40, 48))
    paint = ImageDraw.Draw(image)
    paint.ellipse((10, 43, 30, 47), fill=(25, 29, 22, 56))
    if facing == 'front':
        source = int(action == 'walk' and frame in (0, 2))
        with Image.open(SOURCE / f'{name}-{source}.png') as file:
            original = file.convert('RGBA').resize((40, 48), Image.Resampling.NEAREST)
        # Opposite steps mirror the shoes only. Hair and clothing details stay on the same side.
        if action == 'walk' and frame == 2:
            shoes = original.crop((12, 39, 28, 48)).transpose(Image.Transpose.FLIP_LEFT_RIGHT)
            original.paste(shoes, (12, 39))
        if action == 'idle' and frame == 2:
            draw = ImageDraw.Draw(original)
            draw.line((14, 19, 17, 19), fill=OUTLINE)
            draw.line((22, 19, 25, 19), fill=OUTLINE)
        bounds = original.getbbox()
        image.alpha_composite(original, (0, 46 - bounds[3]))
        return tilt_planes(image, hair, light, outfit, 3) if pitch == 'high' else image

    profile = facing in ('left', 'right')
    right = facing == 'right'
    stride = (3, 1, -3, -1)[frame] if action == 'walk' else 0
    lift = int(frame in (1, 3) and action == 'walk')
    shoulder = 26 + lift
    crown = 3 + lift + int(action == 'idle' and frame == 1)
    if profile:
        for foot, dy in ((20 - stride, 1), (20 + stride, 0)):
            paint.rectangle((foot - 3, 39 - dy, foot + 2, 45 - dy), fill=darken(outfit), outline=OUTLINE)
            toe = foot + (3 if right else -3)
            paint.line((foot, 44 - dy, toe, 44 - dy), fill=COLLAR)
    else:
        for foot, direction in ((16, 1), (23, -1)):
            bottom = 45 - max(0, stride * direction)
            paint.rectangle((foot - 2, 38, foot + 2, bottom), fill=outfit, outline=OUTLINE)
            paint.line((foot - 1, bottom - 1, foot + 1, bottom - 1), fill=COLLAR)

    left, edge = (14, 25) if profile else (12, 27)
    paint.polygon([(left - 2, shoulder + 2), (left + 3, shoulder - 3), (edge - 3, shoulder - 3),
                   (edge + 2, shoulder + 2), (edge, 40), (left, 40)], fill=outfit, outline=OUTLINE)
    if facing == 'back':
        paint.rectangle((17, shoulder + 1, 22, 37), fill=hair, outline=OUTLINE)
        paint.line((18, 36, 21, 36), fill=trim)
    arms = (19 + stride,) if profile else (left - 2, edge + 1)
    for arm in arms:
        paint.rectangle((arm - 1, shoulder + 2, arm + 1, shoulder + 7), fill=outfit, outline=OUTLINE)
        paint.rectangle((arm - 1, shoulder + 6, arm + 1, shoulder + 8), fill=SKIN)

    x, width = (9, 21) if profile else (7, 26)
    head_bottom = shoulder + 1
    paint.polygon([(x, crown + 8), (x + 4, crown + 2), (x + 10, crown),
                   (x + width - 5, crown + 1), (x + width, crown + 7),
                   (x + width, head_bottom - 4), (x + width - 5, head_bottom),
                   (x + 5, head_bottom), (x, head_bottom - 5)], fill=hair, outline=OUTLINE)
    top_depth = 6
    paint.polygon([(x + 2, crown + 8), (x + 7, crown + 2), (x + width - 6, crown + 2),
                   (x + width - 2, crown + 8), (x + width - 7, crown + top_depth),
                   (x + 6, crown + top_depth)], fill=light)
    if facing == 'back':
        for strand in (x + 6, x + width - 7):
            paint.line((strand, crown + top_depth + 1, strand - 1, head_bottom - 2), fill=darken(hair), width=2)
    else:
        face_left, face_right = (19, 29) if right else (10, 20)
        face_top = crown + top_depth + 2
        paint.polygon([(face_left, face_top + 1), (face_right - 2, face_top), (face_right, face_top + 3),
                       (face_right - 1, head_bottom - 3), (face_left + 3, head_bottom - 1),
                       (face_left, head_bottom - 5)], fill=SKIN)
        eye_y = max(face_top + 2, head_bottom - 7)
        eye_x = 25 if right else 12
        paint.line((eye_x, eye_y, eye_x + 2, eye_y), fill=OUTLINE, width=2)
        if frame != 2 or action != 'idle':
            paint.line((eye_x + 1, eye_y + 1, eye_x + 1, eye_y + 3), fill=eye)
        paint.line((face_left + 4, head_bottom - 3, face_left + 5, head_bottom - 3), fill=SHADE)
    clip = x + 2
    if not profile or not right:
        paint.rectangle((clip - 1, crown + 5, clip + 1, crown + 7), fill=trim)
    return tilt_planes(image, hair, light, outfit, crown) if pitch == 'high' else image


def tilt_planes(image, hair, light, outfit, crown):
    """Extend the visible crown and light the shoulders inside the same sprite silhouette."""
    pixels = image.load()
    hair = ImageColor.getrgb(hair)
    light = ImageColor.getrgb(light)
    outfit = ImageColor.getrgb(outfit)
    shoulder = tuple(round(channel + (255 - channel) * .17) for channel in outfit)
    for x in range(9, 31):
        start = next((y for y in range(crown, crown + 9) if pixels[x, y][:3] == light), None)
        if start is None:
            continue
        edge = start
        while edge < crown + 10 and pixels[x, edge][:3] == light:
            edge += 1
        for y in range(edge, min(edge + 2, crown + 11)):
            if pixels[x, y][:3] != hair:
                break
            pixels[x, y] = (*light, 255)
    for y in range(25, 31):
        for x in range(9, 31):
            if pixels[x, y][:3] == outfit and pixels[x, y - 1][:3] != outfit:
                pixels[x, y] = (*shoulder, 255)
    return image


def darken(color):
    return tuple(int(color[i:i + 2], 16) * 3 // 4 for i in (1, 3, 5))


if __name__ == '__main__':
    TARGET.mkdir(exist_ok=True)
    for name in PALETTES:
        for action in ('idle', 'walk'):
            for pitch in ('low', 'high'):
                for facing in ('front', 'back', 'left', 'right'):
                    for frame in range(4):
                        result = sprite(name, pitch, facing, action, frame)
                        result.resize((80, 96), Image.Resampling.NEAREST).save(
                            TARGET / f'{name}-{action}-{pitch}-{facing}-{frame}.png', optimize=True)

"""Bind the legs of the turnaround sprites to a shared walking rig."""

import base64
import io
import json
import math

from PIL import Image, ImageChops, ImageDraw


WALK_CYCLE = (
    ((13, 0, 0), (-13, 0, 0)),
    ((-5, 0, 0), (2, 11, -0.5)),
    ((-13, 0, 0), (13, 0, 0)),
    ((2, 11, -0.5), (-5, 0, 0)),
)


def encode(image):
    output = io.BytesIO()
    image.save(output, format='PNG', optimize=True)
    return base64.b64encode(output.getvalue()).decode('ascii')


def boot_ranges(alpha, floor):
    """Find the two boot widths at the soles. A profile only exposes the near boot."""
    band = alpha.crop((0, floor - 5, alpha.width, floor))
    runs = []
    for x in range(band.width):
        if not band.crop((x, 0, x + 1, band.height)).getbbox():
            continue
        if runs and runs[-1][1] == x:
            runs[-1] = (runs[-1][0], x + 1)
        else:
            runs.append((x, x + 1))
    return sorted(sorted(runs, key=lambda run: run[1] - run[0], reverse=True)[:2])


def bind_legs(image, floor):
    alpha = image.getchannel('A').point(lambda opacity: 255 if opacity >= 128 else 0)
    character_height = floor - alpha.getbbox()[1]
    joint_scale = character_height / 176
    cuff = max(4, round(7 * joint_scale))
    hem = floor - max(10, round(16 * joint_scale))
    ankle = floor - cuff
    ranges = boot_ranges(alpha, floor)
    body = image.copy()
    body.paste((0, 0, 0, 0), (0, hem, image.width, image.height))

    legs = []
    for left, right in ranges:
        center = (left + right) / 2
        upper_width = min(right - left, max(4, round(11 * joint_scale)))
        upper_left = round(center - upper_width / 2)
        shin_texture = image.crop((upper_left, hem, upper_left + upper_width, ankle + 1))
        shoe = image.crop((left, ankle, right, floor))
        skin = shin_texture.getpixel((upper_width // 2, min(2, shin_texture.height - 1)))
        legs.append((center, upper_width, skin, shin_texture, shoe))
    if len(legs) == 1:
        center, width, skin, shin, shoe = legs[0]
        # The far leg is behind the near leg in the source profile.
        legs.insert(0, (center, width, skin, shin, shoe))
    return body, legs, ankle, joint_scale


def knee_position(forward, down, length):
    """Solve a two-bone chain in the sagittal plane, with the knee forward."""
    reach = math.hypot(forward, down)
    bend = math.sqrt(max(0, length * length - reach * reach / 4))
    return forward / 2 + down * bend / reach, down / 2 - forward * bend / reach


def place_texture(canvas, texture, start, end):
    """Bind a sprite to a bone local frame and render it into the target pose."""
    dx, dy = end[0] - start[0], end[1] - start[1]
    length = max(0.01, math.hypot(dx, dy))
    ux, uy = dx / length, dy / length
    scale = texture.height / length
    inverse = (uy, -ux, texture.width / 2 - uy * start[0] + ux * start[1],
               ux * scale, uy * scale, -(ux * start[0] + uy * start[1]) * scale)
    canvas.alpha_composite(texture.transform(canvas.size, Image.Transform.AFFINE, inverse, Image.Resampling.BICUBIC))


def draw_leg(canvas, leg, facing, step, ankle, scale, depth, double_support):
    center, width, skin, shin, shoe = leg
    forward, lift, foot_pitch = step
    side = -1 if facing == 'left' else 1 if facing == 'right' else 0
    hip_y = ankle - 35 * scale
    if not side and double_support:
        # The farther foot projects a little higher in the frontal views.
        away = -forward if facing == 'front' else forward
        lift += max(0, away) * .27
    forward *= scale
    lift *= scale
    knee_forward, knee_down = knee_position(forward, ankle - lift - hip_y, 20 * scale)
    offset = (-1.4 if depth else 1.4) * scale if side else 0
    hip = (center + offset, hip_y)
    knee = (hip[0] + side * knee_forward, hip_y + knee_down)
    foot = (hip[0] + side * forward, ankle - lift)
    draw = ImageDraw.Draw(canvas)
    draw.line((hip, knee), fill=skin, width=width)
    radius = width / 2
    draw.ellipse((knee[0] - radius, knee[1] - radius, knee[0] + radius, knee[1] + radius), fill=skin)
    # The knee and ankle drive the shin. The boot has its own ankle rotation.
    place_texture(canvas, shin, knee, (foot[0], foot[1] + 1))
    angle = side * foot_pitch
    place_texture(canvas, shoe, foot, (foot[0] + math.sin(angle) * shoe.height,
                                      foot[1] + math.cos(angle) * shoe.height))


def walk_pose(body, legs, facing, frame, ankle, scale):
    result = Image.new('RGBA', body.size)
    steps = WALK_CYCLE[frame]
    if facing in ('left', 'back'):
        steps = steps[::-1]
    for index, (leg, step) in enumerate(zip(legs, steps)):
        layer = Image.new('RGBA', body.size)
        draw_leg(layer, leg, facing, step, ankle, scale, index == 0, frame % 2 == 0)
        if index == 0 and facing in ('left', 'right'):
            # Keep the hidden leg readable beneath the skirt and behind the lead limb.
            layer = layer.point([round(value * .77) for value in range(256)] * 3 + list(range(256)))
        result.alpha_composite(layer)
    result.alpha_composite(body)
    return result


def idle_pose(sprite, frame):
    shift = (0, 1, 2, 1)[frame]
    if frame == 3:
        return sprite.transform(sprite.size, Image.Transform.AFFINE, (1, 0, 0.5, 0, 1.005, -1),
                                Image.Resampling.BICUBIC)
    return sprite.transform(sprite.size, Image.Transform.AFFINE, (1, 0, 0, 0, 1 - shift / 200, shift),
                            Image.Resampling.BICUBIC) if shift else sprite


def front_gestures(sprite, dx, dy):
    # Landmarks for the supplied front turnaround, in source pixels.
    upper = [(88, 122), (95, 121), (102, 129), (104, 138), (96, 144), (91, 140), (89, 132)]
    lower = [(96, 137), (103, 133), (108, 141), (113, 147), (115, 151), (119, 156),
             (119, 161), (114, 163), (108, 159), (104, 153), (97, 150), (94, 143)]
    def mask_for(polygon):
        mask = Image.new('L', sprite.size)
        ImageDraw.Draw(mask).polygon([(x + dx, y + dy) for x, y in polygon], fill=255)
        return mask

    upper_mask, lower_mask = mask_for(upper), mask_for(lower)
    arm_mask = ImageChops.lighter(upper_mask, lower_mask)
    body = sprite.copy()
    body.putalpha(ImageChops.subtract(sprite.getchannel('A'), arm_mask))
    upper_layer, lower_layer = sprite.copy(), sprite.copy()
    for layer, mask in ((upper_layer, upper_mask), (lower_layer, lower_mask)):
        layer.putalpha(ImageChops.multiply(sprite.getchannel('A'), mask))
    shoulder, elbow = (93 + dx, 126 + dy), (99 + dx, 139 + dy)
    motions = {
        'highFive': ((0, 0), (50, 28), (77, 33), (38, 26)),
        'attack': ((0, 0), (72, 32), (-76, 15), (-38, 8)),
    }
    groups = {}
    for action, keyframes in motions.items():
        frames = [encode(sprite)]
        for index, (shoulder_angle, elbow_angle) in enumerate(keyframes[1:], start=1):
            pose = body.copy()
            pose.alpha_composite(upper_layer.rotate(shoulder_angle, Image.Resampling.BICUBIC, center=shoulder))
            forearm = lower_layer.rotate(elbow_angle, Image.Resampling.BICUBIC, center=elbow)
            pose.alpha_composite(forearm.rotate(shoulder_angle, Image.Resampling.BICUBIC, center=shoulder))
            if action == 'attack' and index == 2:
                effect = Image.new('RGBA', sprite.size)
                draw = ImageDraw.Draw(effect)
                draw.arc((37 + dx, 121 + dy, 117 + dx, 171 + dy), 15, 156, fill=(255, 181, 105, 215), width=2)
                draw.arc((40 + dx, 125 + dy, 111 + dx, 167 + dy), 24, 145, fill=(255, 231, 172, 180))
                pose.alpha_composite(effect)
            frames.append(encode(pose))
        groups[f'{action}-high-front'] = frames
    return groups


def build_reference_views(frame_path, facings):
    frames = json.loads(frame_path.read_text(encoding='utf-8'))
    if len(frames) != len(facings):
        raise ValueError('四视角原图不完整')
    groups = {}
    for facing, encoded in zip(facings, frames):
        with Image.open(io.BytesIO(base64.b64decode(encoded, validate=True))) as source:
            image = source.convert('RGBA')
        if image.size != (176, 208):
            raise ValueError('四视角原图尺寸无效')
        alpha = image.getchannel('A').point(lambda opacity: 255 if opacity >= 128 else 0)
        box = alpha.getbbox()
        if not box or box[3] - box[1] < 32:
            raise ValueError('四视角原图缺少完整角色')
        _, top, _, bottom = box
        feet = alpha.crop((0, bottom - 8, image.width, bottom)).getbbox()
        dx = round((image.width - feet[0] - feet[2]) / 2)
        sprite = Image.new('RGBA', image.size)
        sprite.alpha_composite(image, (dx, 200 - bottom))
        groups[f'idle-high-{facing}'] = [encode(idle_pose(sprite, frame)) for frame in range(4)]
        body, legs, ankle, scale = bind_legs(sprite, 200)
        groups[f'walk-high-{facing}'] = [
            encode(walk_pose(body, legs, facing, frame, ankle, scale)) for frame in range(len(WALK_CYCLE))
        ]
        if facing == 'front':
            groups.update(front_gestures(sprite, dx, 200 - bottom))
    return groups

import base64
import hashlib
import io
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image, ImageDraw

from server import generate_server


def sheet(grid, empty=False):
    image = Image.new('RGB', (grid * 96, grid * 96), 'white')
    draw = ImageDraw.Draw(image)
    for index in range(grid * grid - int(empty)):
        x, y = (index % grid) * 96, (index // grid) * 96
        draw.rectangle((x + 20, y + 10, x + 70, y + 83), fill=(index + 20, 60, 100))
        draw.rectangle((x + 38, y + 20, x + 45, y + 27), fill='white')
    output = io.BytesIO()
    image.save(output, 'PNG')
    return output.getvalue()


class AvatarServerTest(unittest.TestCase):
    def test_prepared_model_matches_only_its_original_reference(self):
        image = sheet(1)
        with TemporaryDirectory() as root:
            directory = Path(root) / '.local' / 'three-avatar-candidate'
            directory.mkdir(parents=True)
            (directory / 'reference.sha256').write_text(hashlib.sha256(image).hexdigest(), encoding='ascii')
            (directory / 'forma-model.json').write_text('{"version":2,"engine":"forma"}', encoding='utf8')
            (directory / 'papercraft-model.json').write_text('{"version":2,"style":"papercraft"}', encoding='utf8')
            (directory / 'portrait.png').write_bytes(image)
            with patch.object(generate_server, 'BASE_DIR', str(Path(root) / 'server')):
                prefix = 'data:image/png;base64,'
                self.assertEqual(generate_server.prepared_three_avatar(prefix + base64.b64encode(image).decode())['model']['version'], 2)
                self.assertEqual(generate_server.prepared_three_avatar(prefix + base64.b64encode(image).decode(), 'papercraft')['model']['style'], 'papercraft')
                self.assertIsNone(generate_server.prepared_three_avatar(prefix + 'YWJj'))

    def test_uneven_turnaround_cuts_remove_edge_fragments_and_preserve_white_details(self):
        image = Image.new('RGB', (192, 192), 'white')
        draw = ImageDraw.Draw(image)
        for index, (x, y) in enumerate(((47, 20), (124, 20), (32, 117), (116, 117))):
            draw.rectangle((x, y, x + 54, y + 61), fill=(index + 30, 75, 110))
            draw.rectangle((x + 20, y + 10, x + 26, y + 16), fill='white')
        draw.rectangle((0, 3, 5, 8), fill='red')
        output = io.BytesIO()
        image.save(output, 'PNG')
        frames = generate_server.split_action_sheet(output.getvalue(), 2, action='model')
        for index, encoded in enumerate(frames):
            pose = Image.open(io.BytesIO(base64.b64decode(encoded)))
            self.assertEqual(pose.getbbox(), (60, 138, 115, 200))
            self.assertEqual(pose.getpixel((82, 150)), (255, 255, 255, 255))
            self.assertEqual(pose.getpixel((72, 180)), (index + 30, 75, 110, 255))
            self.assertFalse(any(color == (255, 0, 0, 255) for _, color in pose.getcolors()))
        self.assertTrue(generate_server.reconstruct_voxel_avatar(frames)['faces'])

    def test_action_keeps_a_nearby_effect_and_rejects_crossed_poses(self):
        image = Image.new('RGBA', (128, 128))
        draw = ImageDraw.Draw(image)
        draw.rectangle((37, 20, 70, 105), fill='navy')
        draw.rectangle((80, 35, 88, 43), fill='gold')
        draw.rectangle((115, 60, 120, 64), fill='red')
        output = io.BytesIO()
        image.save(output, 'PNG')
        encoded = generate_server.split_action_sheet(output.getvalue(), 1, action='attack')[0]
        colors = {color for _, color in Image.open(io.BytesIO(base64.b64decode(encoded))).getcolors()}
        self.assertIn((255, 215, 0, 255), colors)
        self.assertNotIn((255, 0, 0, 255), colors)
        draw.rectangle((61, 50, 127, 53), fill='navy')
        output = io.BytesIO()
        image.save(output, 'PNG')
        with self.assertRaisesRegex(ValueError, '裁断'):
            generate_server.split_action_sheet(output.getvalue(), 1, action='attack')

    def test_model_turnaround_builds_colored_faces_in_three_dimensions(self):
        (status, data), request = self.generate('model', 2)
        self.assertEqual(status, 200)
        self.assertIn('orthographic turnaround', request['prompt'])
        self.assertEqual(data['model']['version'], 2)
        self.assertEqual(data['model']['engine'], 'forma')
        self.assertEqual(data['model']['resolution'], 64)
        self.assertEqual(request['size'], '2K')
        vertices = data['model']['vertices']
        self.assertGreater(len(set(vertices[2::9])), 4)
        self.assertTrue(any(0 < abs(value) < 1 for value in vertices[3::9]))
        self.assertGreater(len(set(vertices[6::9])), 1)
        self.assertTrue(data['model']['indices'])
        self.assertIn('baseImage', data)
        (status, _), _ = self.generate('model', 2, empty=True)
        self.assertEqual(status, 422)

    def test_flat_preview_uses_dimensional_base_reference(self):
        reference = 'data:image/png;base64,' + base64.b64encode(sheet(1)).decode()
        (status, data), request = self.generate('base2d', 1, reference=reference)
        self.assertEqual(status, 200)
        self.assertEqual(request['extra_body']['image'], [reference])
        self.assertIn('flat 2D pixel sprite', request['prompt'])
        self.assertEqual(Image.open(io.BytesIO(base64.b64decode(data['baseImage']))).size, (512, 512))
        (status, _), request = self.generate('base2d', 1)
        self.assertEqual(status, 400)
        self.assertEqual(request, {})

    def test_shared_map_sprites_only_need_the_original_shape(self):
        reference = 'data:image/png;base64,' + base64.b64encode(sheet(1)).decode()
        (status, data), request = self.generate('mapViews', 4, reference=reference, mapAction='idle', pitch='shared')
        self.assertEqual(status, 200)
        self.assertEqual(request['extra_body']['image'], [reference])
        self.assertIn('three-dimensional pixel-art volumes', request['prompt'])
        self.assertEqual(list(data['mapViews']), [f'idle-high-{facing}' for facing in ('front', 'back', 'left', 'right')])
        self.assertEqual(sum(map(len, data['mapViews'].values())), 16)

    def generate(self, action, grid, empty=False, reference='', **options):
        payload = {} if action is None else {'action': action}
        payload.update(options)
        if reference:
            payload['reference'] = reference
        request = json.dumps(payload).encode()
        output = []
        handler = SimpleNamespace(path='/generate-anime', rfile=io.BytesIO(request),
                                  headers={'Content-Length': len(request)},
                                  _json=lambda status, data: output.append((status, data)))
        response = json.dumps({'data': [{'b64_json': base64.b64encode(sheet(grid, empty)).decode()}]}).encode()
        with patch.dict('os.environ', {'AGNES_API_KEY': 'test'}):
            with patch('urllib.request.urlopen', return_value=io.BytesIO(response)) as upstream:
                generate_server.Handler.do_POST(handler)
        submitted = json.loads(upstream.call_args.args[0].data) if upstream.called else {}
        return output[0], submitted

    def test_full_sheet_order_transparency_and_shared_alignment(self):
        (status, data), request = self.generate('all', 4)
        self.assertEqual(status, 200)
        self.assertEqual(request['size'], '2K')
        self.assertEqual(list(data['actions']), ['walk', 'highFive', 'idle', 'attack'])
        for row, frames in enumerate(data['actions'].values()):
            self.assertEqual(len(frames), 4)
            for col, frame in enumerate(frames):
                image = Image.open(io.BytesIO(base64.b64decode(frame)))
                self.assertEqual(image.size, (176, 208))
                self.assertEqual(image.getpixel((0, 0))[3], 0)
                self.assertEqual(image.getpixel((72, 180)), (row * 4 + col + 20, 60, 100, 255))
                self.assertEqual(image.getpixel((82, 145)), (255, 255, 255, 255))

    def test_single_group_and_legacy_use_four_frames(self):
        (status, data), request = self.generate('highFive', 2)
        self.assertEqual(status, 200)
        self.assertEqual(list(data['actions']), ['highFive'])
        self.assertEqual(len(data['actions']['highFive']), 4)
        self.assertEqual(request['size'], '1K')
        (status, data), _ = self.generate(None, 2)
        self.assertEqual(status, 200)
        self.assertEqual(len(data['frames']), 4)

    def test_base_image_and_reference_forwarding(self):
        (status, data), request = self.generate('base', 1)
        self.assertEqual(status, 200)
        self.assertNotIn('actions', data)
        self.assertIn('neutral standing pose', request['prompt'])
        image = Image.open(io.BytesIO(base64.b64decode(data['baseImage'])))
        self.assertEqual(image.size, (512, 512))
        self.assertEqual(image.getpixel((0, 0))[3], 0)
        reference = 'data:image/png;base64,' + data['baseImage']
        for action, grid in [('all', 4), ('walk', 2), ('idle', 2)]:
            (status, _), request = self.generate(action, grid, reference=reference)
            self.assertEqual(status, 200)
            self.assertEqual(request['extra_body']['image'], [reference])

    def test_blender_is_selected_explicitly_and_missing_runtime_stops_before_upstream(self):
        with patch.object(generate_server, 'find_blender', return_value=None):
            (status, data), request = self.generate('model', 2, modelKind='blender')
        self.assertEqual(status, 503)
        self.assertIn('BLENDER_EXECUTABLE', data['error'])
        self.assertEqual(request, {})

        model = {'version': 2, 'engine': 'blender'}
        with (patch.object(generate_server, 'find_blender', return_value='blender.exe'),
              patch.object(generate_server, 'build_blender_avatar', return_value=model) as build):
            (status, data), request = self.generate('model', 2, modelKind='blender')
        self.assertEqual(status, 200)
        self.assertEqual(data['model'], model)
        frames, executable = build.call_args.args
        self.assertEqual(executable, 'blender.exe')
        self.assertEqual(len(frames), 4)
        self.assertIn('asymmetric ornaments', request['prompt'])

    def test_preview_palette_follows_the_uploaded_reference(self):
        palettes = []
        for color in ((44, 108, 183), (181, 54, 76)):
            image = Image.new('RGB', (144, 96), 'white')
            ImageDraw.Draw(image).rectangle((45, 12, 100, 88), fill=color)
            output = io.BytesIO()
            image.save(output, 'PNG')
            reference = 'data:image/png;base64,' + base64.b64encode(output.getvalue()).decode()
            palettes.append(generate_server.preview_palette(reference, ''))
        self.assertEqual(palettes, [[44, 108, 183], [181, 54, 76]])

    def test_blender_grade_enriches_costume_colors_and_protects_skin(self):
        import colorsys
        from server.avatar_color import vivid_color

        for rgb in ((.20, .39, .66), (.45, .26, .65), (.66, .19, .14)):
            before = colorsys.rgb_to_hsv(*rgb)
            after = colorsys.rgb_to_hsv(*vivid_color(rgb))
            self.assertAlmostEqual(after[0], before[0])
            self.assertGreater(after[1], before[1])
            self.assertGreaterEqual(after[2], before[2])
        skin = (.93, .73, .62)
        self.assertLess(max(abs(before - after) for before, after in zip(skin, vivid_color(skin))), .035)
        self.assertEqual(vivid_color((.97, .96, .94)), (.97, .96, .94))

    def test_reference_views_keep_the_original_face_and_do_not_call_the_image_service(self):
        image = Image.new('RGBA', (176, 208))
        draw = ImageDraw.Draw(image)
        draw.ellipse((58, 28, 128, 96), fill='#242127')
        draw.rectangle((73, 94, 111, 181), fill='#d95532')
        draw.rectangle((78, 180, 90, 199), fill='#693521')
        draw.rectangle((97, 180, 109, 199), fill='#693521')
        output = io.BytesIO()
        image.save(output, 'PNG')
        plane = base64.b64encode(output.getvalue()).decode()
        reference = 'data:image/png;base64,' + plane
        with TemporaryDirectory() as root:
            directory = Path(root) / '.local' / 'three-avatar-candidate'
            directory.mkdir(parents=True)
            (directory / 'reference.sha256').write_text(hashlib.sha256(output.getvalue()).hexdigest())
            (directory / 'round-views.json').write_text(json.dumps([plane] * 4))
            with patch.object(generate_server, 'BASE_DIR', str(Path(root) / 'server')):
                (status, data), upstream = self.generate('referenceViews', 2, reference=reference)
                (wrong, _), wrong_upstream = self.generate('referenceViews', 2, reference='data:image/png;base64,YWJj')
        self.assertEqual(status, 200)
        self.assertEqual(wrong, 422)
        self.assertFalse(upstream or wrong_upstream)
        self.assertEqual(len(data['mapViews']), 10)
        for action in ('idle', 'highFive', 'attack'):
            self.assertEqual(len(set(data['mapViews'][f'{action}-high-front'])), 4)
        for facing in generate_server.MAP_FACINGS:
            idle = data['mapViews'][f'idle-high-{facing}'][0]
            still = Image.open(io.BytesIO(base64.b64decode(idle)))
            walk = data['mapViews'][f'walk-high-{facing}']
            self.assertEqual(len(set(walk)), 4)
            self.assertEqual(still.getbbox()[3], 200)
            for frame in walk:
                pose = Image.open(io.BytesIO(base64.b64decode(frame)))
                self.assertEqual(pose.crop((0, 0, 176, 150)).tobytes(), still.crop((0, 0, 176, 150)).tobytes())
                self.assertEqual(pose.getbbox()[3], 200)

    def test_reference_leg_bends_with_fixed_thigh_and_shin_lengths(self):
        from server.reference_avatar import WALK_CYCLE, knee_position
        import math

        for frame in WALK_CYCLE:
            for forward, lift, _ in frame:
                down = 35 - lift
                knee_forward, knee_down = knee_position(forward, down, 20)
                self.assertAlmostEqual(math.hypot(knee_forward, knee_down), 20)
                self.assertAlmostEqual(math.hypot(forward - knee_forward, down - knee_down), 20)
                self.assertGreater(knee_forward, forward / 2)

    def test_invalid_action_and_blank_frame(self):
        (status, _), request = self.generate('other', 2)
        self.assertEqual(status, 400)
        self.assertEqual(request, {})
        (status, data), _ = self.generate('attack', 2, empty=True)
        self.assertEqual(status, 422)
        self.assertNotIn('actions', data)

    def test_map_views_keep_direction_order_reference_and_ground_shadow(self):
        reference = 'data:image/png;base64,' + base64.b64encode(sheet(1)).decode()
        view_reference = None
        for pitch in ('low', 'high'):
            options = dict(mapAction='walk', pitch=pitch)
            if pitch == 'high':
                options['viewReference'] = view_reference
            (status, data), request = self.generate('mapViews', 4, reference=reference, **options)
            self.assertEqual(status, 200)
            self.assertEqual(request['size'], '2K')
            self.assertEqual(request['extra_body']['image'], [reference, view_reference] if pitch == 'high' else [reference])
            if pitch == 'low':
                view_reference = data['viewReference']
                preview = Image.open(io.BytesIO(base64.b64decode(view_reference.split(',', 1)[1])))
                self.assertEqual(preview.size, (352, 416))
            else:
                self.assertIn('subtle 20 degree', request['prompt'])
            self.assertEqual(list(data['mapViews']), [f'walk-{pitch}-{facing}' for facing in ('front', 'back', 'left', 'right')])
            for row, frames in enumerate(data['mapViews'].values()):
                self.assertEqual(len(frames), 4)
                for col, frame in enumerate(frames):
                    image = Image.open(io.BytesIO(base64.b64decode(frame)))
                    self.assertEqual(image.getbbox()[1], 26)
                    self.assertEqual(image.getpixel((80, 195)), (row * 4 + col + 20, 60, 100, 255))
                    self.assertEqual(image.getpixel((88, 206))[3], 54)
            (status, _), _ = self.generate('mapViews', 4, reference=reference, empty=True, **options)
            self.assertEqual(status, 422)
        (status, _), request = self.generate('mapViews', 4, mapAction='walk', pitch='high')
        self.assertEqual(status, 400)
        self.assertEqual(request, {})
        (status, _), request = self.generate('mapViews', 4, reference=reference, mapAction='walk', pitch='high')
        self.assertEqual(status, 400)
        self.assertEqual(request, {})


if __name__ == '__main__':
    unittest.main()

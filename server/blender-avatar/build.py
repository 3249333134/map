"""Convert the aligned turnaround silhouettes to the mini-program's mesh format."""

import json
import math
import sys
from pathlib import Path

import bmesh
import bpy


# Each quad is wound outward so Blender can remesh the closed voxel surface.
BOUNDARY = (
    ((1, 0, 0), ((1, 0, 0), (1, 1, 0), (1, 1, 1), (1, 0, 1))),
    ((-1, 0, 0), ((0, 0, 1), (0, 1, 1), (0, 1, 0), (0, 0, 0))),
    ((0, 1, 0), ((0, 1, 1), (1, 1, 1), (1, 1, 0), (0, 1, 0))),
    ((0, -1, 0), ((0, 0, 0), (1, 0, 0), (1, 0, 1), (0, 0, 1))),
    ((0, 0, 1), ((1, 0, 1), (1, 1, 1), (0, 1, 1), (0, 0, 1))),
    ((0, 0, -1), ((0, 0, 0), (0, 1, 0), (1, 1, 0), (1, 0, 0))),
)


def remove_fragments(mesh):
    editable = bmesh.new()
    try:
        editable.from_mesh(mesh)
        remaining = set(editable.verts)
        components = []
        while remaining:
            first = remaining.pop()
            group = [first]
            for vertex in group:
                for edge in vertex.link_edges:
                    neighbor = edge.other_vert(vertex)
                    if neighbor in remaining:
                        remaining.remove(neighbor)
                        group.append(neighbor)
            components.append(group)
        if not components:
            return
        main_size = max(map(len, components))
        fragments = [vertex for group in components if len(group) < max(12, main_size * 0.003)
                     for vertex in group]
        bmesh.ops.delete(editable, geom=fragments, context='VERTS')
        editable.to_mesh(mesh)
        mesh.update()
    finally:
        editable.free()


def remesh(solid):
    corners, faces = {}, []
    for x, y, z in sorted(solid):
        for (dx, dy, dz), offsets in BOUNDARY:
            if (x + dx, y + dy, z + dz) not in solid:
                faces.append([corners.setdefault((x + a, y + b, z + c), len(corners))
                              for a, b, c in offsets])
    mesh = bpy.data.meshes.new('Turnaround surface')
    mesh.from_pydata(list(corners), [], faces)
    mesh.update()
    avatar = bpy.data.objects.new('Map character', mesh)
    bpy.context.collection.objects.link(avatar)
    bpy.context.view_layer.objects.active = avatar
    avatar.select_set(True)

    mesh.remesh_voxel_size = 0.8
    bpy.ops.object.voxel_remesh()
    smooth = avatar.modifiers.new('Round silhouette', 'SMOOTH')
    smooth.factor = 0.6
    smooth.iterations = 5
    bpy.ops.object.modifier_apply(modifier=smooth.name)
    remove_fragments(avatar.data)
    avatar.data.calc_loop_triangles()
    triangle_count = len(avatar.data.loop_triangles)
    if triangle_count > 34000:
        simplify = avatar.modifiers.new('Map mesh budget', 'DECIMATE')
        simplify.ratio = 34000 / triangle_count
        bpy.ops.object.modifier_apply(modifier=simplify.name)
    avatar.data.calc_loop_triangles()
    return avatar.data


def sample(pixels, size, x, y):
    x = min(size - 1, max(0, x))
    y = min(size - 1, max(0, y))
    ix, iy = math.floor(x), math.floor(y)
    fx, fy = x - ix, y - iy
    total = 0
    rgb = [0.0, 0.0, 0.0]
    for dy, wy in enumerate((1 - fy, fy)):
        for dx, wx in enumerate((1 - fx, fx)):
            weight = wx * wy
            if weight <= 0:
                continue
            value = pixels[(iy + dy) * size + ix + dx]
            if value >= 0:
                total += weight
                for channel, shift in enumerate((16, 8, 0)):
                    rgb[channel] += ((value >> shift) & 255) * weight
    if total:
        return tuple(channel / (255 * total) for channel in rgb)
    for radius in (1, 2):
        for dy in range(-radius, radius + 1):
            for dx in range(-radius, radius + 1):
                px, py = round(x) + dx, round(y) + dy
                if abs(dx) + abs(dy) == radius and 0 <= px < size and 0 <= py < size:
                    value = pixels[py * size + px]
                    if value >= 0:
                        return tuple(((value >> shift) & 255) / 255 for shift in (16, 8, 0))
    return None


def projection_depths(solid):
    front, back, left, right = ({}, {}, {}, {})
    for x, y, z in solid:
        front[x, y] = max(z, front.get((x, y), z))
        back[x, y] = min(z, back.get((x, y), z))
        left[z, y] = min(x, left.get((z, y), x))
        right[z, y] = max(x, right.get((z, y), x))
    return front, back, left, right


def surface_color(maps, depths, size, texture_size, position, normal):
    x, y, z = (value - 0.5 for value in position)
    last = size - 1
    row = last - y
    texture_scale = texture_size / size
    def texel(view, column):
        return sample(maps[view], texture_size, (column + .5) * texture_scale - .5,
                      (row + .5) * texture_scale - .5)

    front = texel(0, x) if normal.z >= 0 else texel(1, last - x)
    side = texel(3, z) if normal.x >= 0 else texel(2, last - z)
    if not front:
        return side or (0.38, 0.38, 0.38)
    if not side:
        return front
    # Keep the dominant view sharp, blending mainly around the corners.
    front_weight = (abs(normal.z) + 0.08) ** 4
    side_weight = abs(normal.x) ** 4
    # A visible texture should not be projected through another part of the character.
    xy, zy = (round(x), round(y)), (round(z), round(y))
    front_gap = depths[0].get(xy, z) - z if normal.z >= 0 else z - depths[1].get(xy, z)
    side_gap = depths[3].get(zy, x) - x if normal.x >= 0 else x - depths[2].get(zy, x)
    front_weight /= 1 + (max(0, front_gap - 1) / 1.5) ** 4
    side_weight /= 1 + (max(0, side_gap - 1) / 1.5) ** 4
    # Reduce cross-fading where two projections disagree on an actual color edge.
    disagreement = max(abs(a - b) for a, b in zip(front, side))
    sharpness = 1 + min(1.6, max(0, disagreement - .18) * 4)
    front_weight **= sharpness
    side_weight **= sharpness
    blend = front_weight / (front_weight + side_weight)
    return tuple(a * blend + b * (1 - blend) for a, b in zip(front, side))


def build(volume):
    size = volume['size']
    density = volume['solid']
    solid = set(zip(density[::3], density[1::3], density[2::3]))
    mesh = remesh(solid)
    depths = projection_depths(solid)
    if not mesh.vertices or len(mesh.vertices) > 24444 or not 0 < len(mesh.loop_triangles) <= 40000:
        raise ValueError('Blender mesh outside the mini-program mesh budget')
    floor = min(vertex.co.y for vertex in mesh.vertices)
    scale = 36 / size
    vertices = []
    for vertex in mesh.vertices:
        x, y, z = vertex.co
        color = surface_color(volume['maps'], depths, size, volume.get('textureSize', size), vertex.co, vertex.normal)
        values = (x * scale, (y - floor) * scale, z * scale, *vertex.normal, *color)
        vertices.extend(round(value, 4) for value in values)
    indices = [index for triangle in mesh.loop_triangles for index in triangle.vertices]
    return {'version': 2, 'size': 36, 'resolution': size, 'surfaceRevision': 2,
            'engine': 'blender', 'vertices': vertices, 'indices': indices}


if __name__ == '__main__':
    source, output = map(Path, sys.argv[sys.argv.index('--') + 1:])
    volume = json.loads(source.read_text(encoding='utf-8'))
    output.write_text(json.dumps(build(volume), separators=(',', ':')), encoding='utf-8')

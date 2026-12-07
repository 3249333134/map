"""Resolve sprite crops and keep the main subject plus nearby artwork."""

import re
from collections import defaultdict

from PIL import Image, ImageChops, ImageDraw, ImageOps


def transparent_sheet(sheet):
    sheet = sheet.convert('RGBA')
    if sheet.getchannel('A').getextrema() != (255, 255):
        return sheet
    red, green, blue, _ = sheet.split()
    white = ImageChops.darker(ImageChops.darker(red, green), blue)
    mask = ImageOps.expand(white.point(lambda value: 255 if value > 242 else 0), border=1, fill=255)
    ImageDraw.floodfill(mask, (0, 0), 128)
    sheet.putalpha(mask.crop((1, 1, sheet.width + 1, sheet.height + 1))
                   .point(lambda value: 0 if value == 128 else 255))
    return sheet


def gutter_cuts(projection, count):
    length = len(projection)
    cuts = [0]
    radius = length // (count * 5)
    for index in range(1, count):
        expected = index * length // count
        # Keep the nominal division when it is clear. Otherwise use the nearest
        # pair of blank scanlines within this slot's search window.
        candidates = (cut for cut in range(expected - radius, expected + radius + 1)
                      if not projection[cut - 1] and not projection[cut])
        cuts.append(min(candidates, key=lambda cut: abs(cut - expected), default=expected))
    return [*cuts, length]


def frame_rectangles(alpha, grid):
    _, rows = alpha.getprojection()
    ys = gutter_cuts(rows, grid)
    for top, bottom in zip(ys, ys[1:]):
        columns, _ = alpha.crop((0, top, alpha.width, bottom)).getprojection()
        xs = gutter_cuts(columns, grid)
        for left, right in zip(xs, xs[1:]):
            yield left, top, right, bottom


def components(mask):
    """Find 8-connected regions using opaque runs in each scanline."""
    pixels = mask.tobytes()
    runs, parents, previous = [], [], []

    def root(index):
        while parents[index] != index:
            parents[index] = parents[parents[index]]
            index = parents[index]
        return index

    for y in range(mask.height):
        current = []
        offset = y * mask.width
        cursor = 0
        for match in re.finditer(rb'\xff+', pixels[offset:offset + mask.width]):
            left, right = match.span()
            index = len(runs)
            parents.append(index)
            runs.append((y, left, right))
            current.append(index)
            while cursor < len(previous) and runs[previous[cursor]][2] < left:
                cursor += 1
            neighbor = cursor
            while neighbor < len(previous) and runs[previous[neighbor]][1] <= right:
                parents[root(previous[neighbor])] = root(index)
                neighbor += 1
        previous = current
    groups = defaultdict(list)
    for index, run in enumerate(runs):
        groups[root(index)].append(run)
    return groups.values()


def clean_frame(frame, keep_effects=False):
    alpha = frame.getchannel('A')
    groups = []
    for runs in components(alpha.point(lambda value: 255 if value >= 32 else 0)):
        area = sum(right - left for _, left, right in runs)
        if area < 4:
            continue
        bounds = (min(run[1] for run in runs), runs[0][0],
                  max(run[2] for run in runs), runs[-1][0] + 1)
        groups.append((area, bounds, runs))
    error = ValueError('动作图集有空白帧或角色被裁断，请重新生成')
    if not groups:
        raise error
    main_area, subject, main = max(groups, key=lambda group: group[0])
    l, t, r, b = subject
    if min(r - l, b - t) < 12 or l == 0 or t == 0 or r == frame.width or b == frame.height:
        raise error
    subject_height = b - t
    distance = max(2, round(subject_height * (.22 if keep_effects else .07)))
    mask = Image.new('L', frame.size)
    draw = ImageDraw.Draw(mask)
    for area, (left, top, right, bottom), runs in groups:
        if runs is not main:
            if left == 0 or top == 0 or right == frame.width or bottom == frame.height:
                continue
            gap_x = max(0, l - right, left - r)
            gap_y = max(0, t - bottom, top - b)
            if gap_x ** 2 + gap_y ** 2 > distance ** 2:
                continue
            if bottom - top >= subject_height * .65 and area >= main_area * .35 and gap_x > 1:
                raise ValueError('动作格内出现多个角色，请重新生成')
        for y, left, right in runs:
            draw.line((left, y, right - 1, y), fill=255)
    frame.putalpha(ImageChops.multiply(alpha, mask))
    return frame, subject

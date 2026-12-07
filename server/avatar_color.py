"""Apply an avatar color grade without washing out the face or pale trim."""

import colorsys


def vivid_color(rgb):
    hue, saturation, value = colorsys.rgb_to_hsv(*rgb)
    if saturation < .10 or value < .16:
        return rgb
    # The warm, lighter copper-to-peach range needs less gain than dyed fabric.
    skin = .025 <= hue <= .13 and .16 <= saturation < .58 and value >= .58
    gain = 1.08 if skin else 1.45
    chroma_weight = min(1, (saturation - .10) / .24)
    saturation = max(saturation, min(.97, saturation * (1 + (gain - 1) * chroma_weight)))
    if not skin:
        value += (1 - value) * .10 * chroma_weight
    return colorsys.hsv_to_rgb(hue, saturation, value)


def vivid_mesh(model):
    vertices = model['vertices']
    for index in range(6, len(vertices), 9):
        rgb = vivid_color(vertices[index:index + 3])
        vertices[index:index + 3] = [round(channel, 4) for channel in rgb]
    return model

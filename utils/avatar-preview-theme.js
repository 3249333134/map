const DEFAULT_PALETTE = [127, 145, 113]

function validPalette(value) {
  return Array.isArray(value) && value.length === 3
    && value.every(channel => Number.isFinite(channel) && channel >= 0 && channel <= 255)
}

function previewBackground(palette, alternate = false) {
  const colors = validPalette(palette) ? palette : DEFAULT_PALETTE
  const tint = mix => 'rgb(' + colors.map(value => Math.round(248 + (value - 248) * mix)).join(',') + ')'
  return `background: linear-gradient(160deg, ${tint(alternate ? .21 : .06)}, ${tint(alternate ? .06 : .24)})`
}

module.exports = { validPalette, previewBackground }

// 仅为内置演示条目提供生成示意图，不作为真实地点或用户内容的封面。
const covers = {
  1: ['街角的咖啡馆', 'cafe'],
  2: ['沿着河边散散步', 'river'],
  3: ['公园里的午后', 'park'],
  7: ['周末 Cos 摄影互勉', 'photo-walk']
}
module.exports = function demoCover(row) {
  const entry = covers[row.id]
  return entry && entry[0] === row.title ? [`/static/demo-covers/${entry[1]}.jpg`] : []
}

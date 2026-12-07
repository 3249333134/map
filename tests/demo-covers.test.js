const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const demoCover = require('../data/demo-covers')
const demo = require('../utils/demo-store')

test('演示配图可读取，只有明确匹配的四条种子内容补图', async () => {
  const seeds = [[1, '街角的咖啡馆'], [2, '沿着河边散散步'], [3, '公园里的午后'], [7, '周末 Cos 摄影互勉']]
  for (const [id, title] of seeds) {
    const [cover] = demoCover({ id, title })
    assert.ok(fs.existsSync(path.join(__dirname, '..', cover)))
    assert.ok(fs.statSync(path.join(__dirname, '..', cover)).size < 120000)
    const detail = await demo.request('content.get', { id })
    assert.equal(detail.images[0], cover)
  }
  assert.deepEqual(demoCover({ id: 1, title: '用户新发布' }), [])
  assert.deepEqual(demoCover({ id: 'cloud-id', title: '街角的咖啡馆' }), [])
  const plain = await demo.request('content.get', { id: 4 })
  assert.deepEqual(plain.images, [])
})

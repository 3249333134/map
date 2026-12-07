const { test } = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')

test('活动地图使用数字标记，分页后仍打开对应字符串 ID 的详情', async () => {
  let definition, opened
  const row = id => ({ id, title: id, latitude: 30.65, longitude: 104.06, startAt: Date.now() + 86400000, capacity: 12 })
  let response = { items: [row('activity-a')], cursor: 'next' }
  vm.runInNewContext(fs.readFileSync(require.resolve('../pages/activities/index.js'), 'utf8'), {
    Page: value => { definition = value },
    require: name => name.endsWith('/map-view') ? require('../utils/map-view') : name.includes('map-panel') ? require('../utils/map-panel') : name.endsWith('/panel') ? require('../utils/panel') : name.includes('navigation') ? { syncTabBar() {} } : { config: { demoMode: true }, decorate: item => item, request: async () => response },
    getApp: () => ({ globalData: { center: { latitude: 30.6, longitude: 104 } } }),
    wx: { navigateTo: value => { opened = value.url } }
  })
  const page = { ...definition, data: structuredClone(definition.data), setData(patch) { Object.assign(this.data, patch) } }
  global.wx = { getWindowInfo: () => ({ windowHeight: 800, screenHeight: 800, safeArea: { bottom: 780 } }) }
  page.onLoad()
  assert.equal(page.data.panelHeight, 403)
  page.cyclePanel()
  assert.equal(page.data.panelHeight, 549)
  page.cyclePanel()
  assert.equal(page.data.panelHeight, 84)
  page.cyclePanel()
  assert.equal(page.data.panelHeight, 403)
  await page.load()
  assert.equal(page.data.markers[0].id, 1)
  assert.equal(page.data.latitude, 30.6)
  assert.equal(page.data.mapScale, 18)
  response = { items: [row('activity-b')], cursor: null }
  await page.load(true)
  assert.equal(page.data.markers.length, 2)
  page.focusCard({ currentTarget: { dataset: { id: 'activity-b' } } })
  assert.equal(page.data.selectedId, 'activity-b')
  assert.equal(page.data.mapScale, 18)
  assert.equal(page.data.markers[1].callout.display, 'ALWAYS')
  page.markerTap({ detail: { markerId: 2 } })
  assert.equal(opened, '/pages/detail/index?id=activity-b')
  response = { items: [], cursor: null }
  await page.load()
  assert.equal(page.data.markers.length, 0)
})

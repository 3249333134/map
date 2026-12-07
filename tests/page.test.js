const { test } = require('node:test')
const assert = require('node:assert/strict')
let definition
require('../config/cloud').demoMode = true
global.Page = page => { definition = page }
const defaultWindow = { windowHeight: 800, screenHeight: 850, safeArea: { bottom: 830 } }
global.wx = { getWindowInfo: () => defaultWindow, hideKeyboard: () => {} }
require('../pages/index/index')
function page() {
  const instance = { ...definition, data: structuredClone(definition.data) }
  instance.setData = (values, callback) => { Object.assign(instance.data, values); if (callback) callback() }
  instance.onLoad()
  return instance
}
test('首页初始使用街区缩放，刷新列表不自动重设地图比例', () => {
  const instance = page()
  assert.equal(instance.data.scale, 18)
  instance.setData({ scale: 19 })
  instance.scheduleMapFit()
  assert.equal(instance.data.scale, 19)
  assert.equal(instance.mapFitTimer, undefined)
})
test('附近动态用手机坐标回中，切回 Cos 后不会应用迟到的手机位置', () => {
  const instance = page()
  let location
  const previousGetLocation = wx.getLocation
  const originalApp = global.getApp
  const globalData = {}
  global.getApp = () => ({ globalData })
  wx.getLocation = options => { location = options }
  instance.fetchFeed = () => {}
  instance.loadPeople = () => {}
  instance.map = { getScale: ({ success }) => success({ scale: 19.25 }) }
  try {
    instance.switchToPosts()
    assert.equal(location.type, 'gcj02')
    location.success({ latitude: 30.65, longitude: 104.08 })
    assert.equal(instance.data.deviceMapMarker.latitude, 30.65)
    assert.equal(instance.data.deviceMapMarker.longitude, 104.08)
    assert.equal(instance.data.longitude, 104.08)
    assert.equal(instance.data.scale, 19.25)
    instance.locate()
    const lateLocation = location
    instance.map = null
    instance.switchToPeople()
    lateLocation.success({ latitude: 30.65, longitude: 104.09 })
    assert.equal(instance.data.longitude, 104.08)
  } finally {
    wx.getLocation = previousGetLocation
    global.getApp = originalApp
  }
})

test('未上图时点击附近 Cos 地图只移动本机形象，动态页点击地图不会移动形象', async () => {
  const instance = page()
  const avatar = require('../utils/own-map-avatar')
  const originalApp = global.getApp
  const originalToast = wx.showToast
  const globalData = {}
  global.getApp = () => ({ globalData })
  wx.showToast = () => {}
  instance.animateOwnMarker = async () => {}
  try {
    avatar.setPresence(instance, null)
    await instance.mapTap({ detail: { latitude: 30.652, longitude: 104.065 } })
    assert.deepEqual(avatar.position(), { latitude: 30.652, longitude: 104.065 })
    assert.equal(instance.data.ownPresence, null)
    instance.setData({ feedMode: 'posts' })
    await instance.mapTap({ detail: { latitude: 30.653, longitude: 104.066 } })
    assert.deepEqual(avatar.position(), { latitude: 30.652, longitude: 104.065 })
  } finally {
    global.getApp = originalApp
    wx.showToast = originalToast
  }
})
test('页面初始化、搜索和分类组合筛选', () => {
  const instance = page()
  assert.equal(instance.data.panelHeight, 403)
  assert.equal(instance.data.bottomBarHeight, 68)
  assert.equal(instance.data.bottomBarHeight - instance.data.safeBottom, 48, '安全区只由外层容器加一次')
  assert.equal(instance.data.safeBottom, 20)
  instance.search({ detail: { value: '公园' } })
  assert.equal(instance.data.items.length, 2)
  instance.category({ currentTarget: { dataset: { category: '户外' } } })
  assert.equal(instance.data.items.length, 2)
  instance.search({ detail: { value: '不存在的地点' } })
  assert.equal(instance.data.items.length, 0)
})
test('条目一次点击打开完整内容，保留地图缩放，详情不受收起按钮影响', async () => {
  const instance = page()
  instance.map = { getScale: ({ success }) => success({ scale: 19.25 }) }
  instance.selectItem({ currentTarget: { dataset: { id: 3 } } })
  assert.equal(instance.data.panelHeight, 403)
  assert.equal(instance.data.selectedItem.id, 3)
  assert.equal(instance.data.collapsed, false)
  assert.equal(instance.data.viewMode, 'detail')
  instance.togglePanel()
  assert.equal(instance.data.panelHeight, 403)
  await new Promise(resolve => setTimeout(resolve, 280))
  assert.equal(instance.data.scale, 19.25)
  assert.equal(instance.data.longitude, 104.055)
  assert.ok(instance.data.latitude < 30.6587)
})
test('拖动限制高度，取消时吸附并清理手势', () => {
  const instance = page()
  instance.dragStart({ touches: [{ clientY: 450 }] })
  instance.dragMove({ touches: [{ clientY: -900 }] })
  assert.equal(instance.data.panelHeight, 549)
  instance.dragCancel()
  assert.equal(instance.data.dragging, false)
  assert.equal(instance.drag, null)
  assert.equal(instance.data.panelHeight, 549)
})
test('无安全区和小屏幕时，底栏与面板按可用高度计算', () => {
  try {
    wx.getWindowInfo = () => ({ windowHeight: 568, screenHeight: 568 })
    const instance = page()
    assert.equal(instance.data.safeBottom, 0)
    assert.equal(instance.data.bottomBarHeight, 48)
    assert.deepEqual(instance.targets, [84, 286, 390])
    assert.equal(instance.data.panelHeight, 286)
    assert.equal(instance.targets[0], 84, '收起后容纳 28px 把手区、44px 搜索框和 12px 间距')
    instance.togglePanel()
    assert.equal(instance.data.panelHeight, 84)
    wx.getWindowInfo = () => defaultWindow
    instance.onResize()
    assert.equal(instance.data.collapsed, true)
    assert.equal(instance.data.panelHeight, 84)
  } finally { wx.getWindowInfo = () => defaultWindow }
})
test('面板按钮循环三档，尺寸变化保留大列表档位', () => {
  const instance = page()
  instance.cyclePanel()
  assert.equal(instance.data.panelHeight, 549)
  assert.equal(instance.data.panelExpanded, true)
  instance.onResize()
  assert.equal(instance.data.panelHeight, 549)
  instance.cyclePanel()
  assert.equal(instance.data.panelHeight, 84)
  assert.equal(instance.data.collapsed, true)
  instance.cyclePanel()
  assert.equal(instance.data.panelHeight, 403)
  assert.equal(instance.data.collapsed, false)
  assert.equal(instance.data.panelExpanded, false)
})

test('收起后慢速上拖可展开，拖完不会被按钮的误触立即收起', () => {
  const instance = page()
  instance.togglePanel()
  instance.dragStart({ touches: [{ clientY: 700 }] })
  instance.dragMove({ touches: [{ clientY: 660 }] })
  instance.drag.lastTime = Date.now() - 101
  instance.dragEnd()
  assert.equal(instance.data.collapsed, false)
  assert.equal(instance.data.panelHeight, instance.targets[1])
  instance.togglePanel()
  assert.equal(instance.data.collapsed, false)
})
test('手指未松开时上拖就展示内容，下拖到最小高度才隐藏', () => {
  const instance = page()
  instance.togglePanel()
  instance.dragStart({ touches: [{ clientY: 700 }] })
  instance.dragMove({ touches: [{ clientY: 450 }] })
  assert.equal(instance.data.dragging, true)
  assert.equal(instance.data.panelHeight, 334)
  assert.equal(instance.data.collapsed, false, '面板已拉高时不能继续隐藏标题、分类和列表')
  assert.ok(instance.data.items.length > 0)
  instance.dragMove({ touches: [{ clientY: 690 }] })
  assert.equal(instance.data.collapsed, false, '尚未回到最小高度时保留内容')
  instance.dragMove({ touches: [{ clientY: 700 }] })
  assert.equal(instance.data.panelHeight, 84)
  assert.equal(instance.data.collapsed, true)
  instance.dragCancel()
})
test('下拖收起后再次上拖，连续往返正常', () => {
  const instance = page()
  for (let count = 0; count < 3; count++) {
    instance.dragStart({ touches: [{ clientY: 400 }] })
    instance.dragMove({ touches: [{ clientY: 440 }] })
    instance.drag.lastTime = Date.now() - 101
    instance.dragEnd()
    assert.equal(instance.data.collapsed, true)
    assert.equal(instance.data.panelHeight, 84)
    instance.dragStart({ touches: [{ clientY: 700 }] })
    instance.dragMove({ touches: [{ clientY: 660 }] })
    instance.drag.lastTime = Date.now() - 101
    instance.dragEnd()
    assert.equal(instance.data.panelHeight, instance.targets[1])
  }
})
test('收起状态轻触和小幅抖动保持收起，取消拖动回最近档位', () => {
  const instance = page()
  instance.togglePanel()
  instance.dragStart({ touches: [{ clientY: 700 }] })
  instance.dragEnd()
  assert.equal(instance.data.collapsed, true)
  instance.dragStart({ touches: [{ clientY: 700 }] })
  instance.dragMove({ touches: [{ clientY: 696 }] })
  instance.dragEnd()
  assert.equal(instance.data.collapsed, true)
  instance.dragStart({ touches: [{ clientY: 700 }] })
  instance.dragMove({ touches: [{ clientY: 660 }] })
  instance.dragCancel()
  assert.equal(instance.data.panelHeight, 84)
})
test('错误提示避开顶部胶囊，尺寸变化时终止旧手势', () => {
  try {
    wx.getMenuButtonBoundingClientRect = () => ({ bottom: 88 })
    const instance = page()
    assert.equal(instance.data.topInset, 100)
    instance.dragStart({ touches: [{ clientY: 450 }] })
    instance.onResize()
    assert.equal(instance.drag, null)
    assert.equal(instance.data.dragging, false)
  } finally { delete wx.getMenuButtonBoundingClientRect }
})
test('四个底栏标签同级切换，发布单独打开，保留地图浏览状态', () => {
  const tabs = []
  const stacked = []
  global.getCurrentPages = () => [{ route: 'pages/index/index' }]
  wx.switchTab = options => tabs.push(options.url)
  wx.navigateTo = options => stacked.push(options.url)
  const instance = page()
  const before = structuredClone(instance.data)
  for (const id of ['home', 'service', 'publish', 'message', 'profile']) instance.navigationTap({ detail: { value: id } })
  assert.deepEqual(tabs, ['/pages/activities/index', '/pages/notifications/index', '/pages/me/index'])
  assert.deepEqual(stacked, ['/pages/publish/index'])
  assert.deepEqual(instance.data, before)
})
test('键盘开启时面板位于键盘上方，关闭后保持结果展开', () => {
  const instance = page()
  instance.togglePanel()
  instance.searchFocus()
  instance.keyboardChanged({ detail: { height: 300 } })
  assert.equal(instance.data.keyboardHeight, 300)
  assert.equal(instance.data.panelBottom, 300)
  assert.equal(instance.data.panelHeight, 275)
  assert.equal(instance.data.collapsed, false)
  instance.searchFocus()
  instance.keyboardChanged({ detail: { height: 0 } })
  assert.equal(instance.data.panelHeight, 403)
  assert.equal(instance.data.panelBottom, 68)
  assert.equal(instance.data.searchFocused, false)
})
test('开发者工具使用实体键盘时，初始零高度事件不会结束输入', () => {
  const instance = page()
  instance.searchFocus()
  instance.keyboardChanged({ detail: { height: 0 } })
  assert.equal(instance.data.searchFocused, true)
  instance.search({ detail: { value: '公园' } })
  assert.equal(instance.data.items.length, 2)
  instance.finishSearch()
})
test('输入中忽略键盘导致的窗口收缩，收起键盘后仍按完整窗口布局', () => {
  const instance = page()
  instance.searchFocus()
  try {
    wx.getWindowInfo = () => ({ ...defaultWindow, windowHeight: 500 })
    instance.onResize()
    assert.equal(instance.windowHeight, 800)
    instance.keyboardChanged({ detail: { height: 300 } })
    instance.finishSearch()
    assert.equal(instance.data.panelHeight, 403)
  } finally { wx.getWindowInfo = () => defaultWindow }
})
test('确认搜索会展开结果；清空和无结果恢复入口都能恢复示例', () => {
  const instance = page()
  instance.togglePanel()
  instance.searchFocus()
  instance.keyboardChanged({ detail: { height: 300 } })
  instance.search({ detail: { value: '公园' } })
  instance.confirmSearch()
  assert.equal(instance.data.panelHeight, 403)
  assert.equal(instance.data.items.length, 2)
  assert.deepEqual(instance.data.markers.map(marker => marker.id), instance.data.items.map(item => item.id))
  instance.clearSearch()
  assert.equal(instance.data.items.length, 6)
  instance.search({ detail: { value: '不存在' } })
  assert.deepEqual(instance.data.markers, [])
  instance.resetFilters()
  assert.equal(instance.data.items.length, 6)
  assert.equal(instance.data.query, '')
})
test('地图和列表打开同一内容卡，返回浏览保留高亮并定位条目', () => {
  const instance = page()
  instance.selectItem({ currentTarget: { dataset: { id: 3 } } })
  assert.equal(instance.data.panelHeight, 403)
  assert.equal(instance.data.viewMode, 'detail')
  assert.equal(instance.data.selectedItem.title, '公园里的午后')
  assert.equal(instance.data.markers.filter(marker => marker.callout.display === 'ALWAYS').length, 1)
  instance.returnToBrowse()
  assert.equal(instance.data.viewMode, 'browse')
  assert.equal(instance.data.scrollIntoView, 'point-3')
  assert.equal(instance.data.panelHeight, 403)
  instance.markerTap({ detail: { markerId: 5 } })
  assert.equal(instance.data.selectedId, 5)
  assert.equal(instance.data.viewMode, 'detail')
  assert.equal(instance.data.panelHeight, 403)
  instance.returnToBrowse()
  assert.equal(instance.data.scrollIntoView, 'point-5')
  assert.equal(instance.data.selectedItem.id, 5)
})
test('筛掉选中点会清理详情和高亮，过期地图事件不会选中隐藏条目', () => {
  const instance = page()
  instance.selectItem({ currentTarget: { dataset: { id: 3 } } })
  instance.category({ currentTarget: { dataset: { category: '日常' } } })
  assert.equal(instance.data.selectedId, 0)
  assert.equal(instance.data.viewMode, 'browse')
  assert.equal(instance.data.panelHeight, 403)
  assert.equal(instance.data.markers.length, 2)
  instance.markerTap({ detail: { markerId: 3 } })
  assert.equal(instance.data.selectedId, 0)
})
test('连续滚动后筛选总能回顶，不依赖 scrollTop 数据恰好变化', () => {
  const instance = page()
  const updates = []
  instance.setData = (values, callback) => { updates.push(values); Object.assign(instance.data, values); if (callback) callback() }
  for (const position of [300, 170]) {
    instance.scrolled({ detail: { scrollTop: position } })
    instance.filter()
    assert.ok(updates.some(update => update.scrollTop === position))
    assert.equal(instance.data.scrollTop, 0)
  }
})
test('页面隐藏会结束手势和输入，迟到的键盘事件不会重新打开面板', () => {
  const instance = page()
  instance.searchFocus()
  instance.keyboardChanged({ detail: { height: 300 } })
  instance.onHide()
  assert.equal(instance.data.keyboardHeight, 0)
  assert.equal(instance.data.searchFocused, false)
  instance.keyboardChanged({ detail: { height: 300 } })
  assert.equal(instance.data.keyboardHeight, 0)
  instance.dragStart({ touches: [{ clientY: 400 }] })
  instance.dragMove({ touches: [{ clientY: 360 }] })
  instance.onHide()
  assert.equal(instance.data.dragging, false)
  assert.equal(instance.drag, null)
})
test('地图取景为面板和顶部胶囊预留空间，卸载后取消取景', async () => {
  const instance = page()
  const frames = []
  instance.map = { includePoints: frame => frames.push(frame) }
  instance.selectItem({ currentTarget: { dataset: { id: 3 } } })
  await new Promise(resolve => setTimeout(resolve, 280))
  assert.equal(frames.length, 1)
  assert.equal(frames[0].padding[2], instance.data.panelBottom + instance.data.panelHeight + 24)
  assert.equal(frames[0].points.length, 2)
  instance.scheduleMapFit()
  instance.onUnload()
  await new Promise(resolve => setTimeout(resolve, 280))
  assert.equal(frames.length, 1)
})
test('地图和列表查看动作完全一致，长内容保持完整且详情不可误拖', () => {
  const fromList = page()
  const fromMap = page()
  const longText = '这是一段需要滚动阅读的内容。'.repeat(200)
  for (const instance of [fromList, fromMap]) {
    instance.data.items = [{ ...instance.data.items[2], text: longText }]
  }
  fromList.selectItem({ currentTarget: { dataset: { id: 3 } } })
  fromMap.markerTap({ detail: { markerId: 3 } })
  assert.deepEqual(fromList.data, fromMap.data)
  assert.equal(fromList.data.selectedItem.text, longText)
  fromList.dragStart({ touches: [{ clientY: 500 }] })
  fromList.dragMove({ touches: [{ clientY: 750 }] })
  fromList.dragEnd()
  assert.equal(fromList.data.viewMode, 'detail')
  assert.equal(fromList.data.dragging, false)
  assert.equal(fromList.data.panelHeight, 403)
})
test('收起按钮在键盘出现时一次收起列表，不要求先关闭键盘再点一次', () => {
  const instance = page()
  instance.searchFocus()
  instance.keyboardChanged({ detail: { height: 300 } })
  instance.togglePanel()
  assert.equal(instance.data.searchFocused, false)
  assert.equal(instance.data.keyboardHeight, 0)
  assert.equal(instance.data.panelHeight, 84)
})
test('返回浏览保留筛选、高亮和原条目，取消尚未执行的选点缩放', async () => {
  const instance = page()
  const frames = []
  instance.map = { includePoints: frame => frames.push(frame) }
  instance.category({ currentTarget: { dataset: { category: '户外' } } })
  instance.search({ detail: { value: '公园' } })
  instance.selectPoint(3)
  const center = [instance.data.latitude, instance.data.longitude, instance.data.scale]
  instance.returnToBrowse()
  await new Promise(resolve => setTimeout(resolve, 280))
  assert.equal(frames.length, 0)
  assert.equal(instance.data.query, '公园')
  assert.equal(instance.data.activeCategory, '户外')
  assert.equal(instance.data.selectedId, 3)
  assert.equal(instance.data.scrollIntoView, 'point-3')
  assert.deepEqual([instance.data.latitude, instance.data.longitude, instance.data.scale], center)
})
test('连续拖动与切换列表不重新取景，打字期间不自动缩放，结束搜索才调整一次', async () => {
  const instance = page()
  const frames = []
  instance.map = { includePoints: frame => frames.push(frame) }
  instance.selectPoint(3)
  await new Promise(resolve => setTimeout(resolve, 280))
  assert.equal(frames.length, 1)
  instance.returnToBrowse()
  instance.togglePanel()
  instance.dragStart({ touches: [{ clientY: 700 }] })
  instance.dragMove({ touches: [{ clientY: 650 }] })
  instance.dragEnd()
  instance.searchFocus()
  instance.search({ detail: { value: '公' } })
  instance.search({ detail: { value: '公园' } })
  await new Promise(resolve => setTimeout(resolve, 280))
  assert.equal(frames.length, 1)
  instance.finishSearch()
  await new Promise(resolve => setTimeout(resolve, 280))
  assert.equal(frames.length, 2)
  assert.equal(instance.data.viewMode, 'browse')
  assert.equal(instance.data.collapsed, false)
  instance.onUnload()
})

test('卡片作者信息栏只把地点置于地图中央，不打开详情', async () => {
  const instance = page()
  instance.map = { getScale: ({ success }) => success({ scale: 18 }) }
  instance.focusPost({ currentTarget: { dataset: { id: 3 } } })
  assert.equal(instance.data.viewMode, 'browse')
  assert.equal(instance.data.selectedId, 3)
  await new Promise(resolve => setTimeout(resolve, 280))
  assert.equal(instance.data.longitude, 104.0550)
  assert.ok(instance.data.latitude < 30.6587, '地点应落在面板上方的可见地图区域')
  instance.onUnload()
})

test('左右滑动切换附近 Cos 与附近动态，分类栏与纵向滑动不误触发', () => {
  const instance = page()
  instance.fetchFeed = () => {}
  instance.loadPeople = () => {}
  const swipe = (fromX, toX, fromY, toY) => {
    instance.swipeStart({ touches: [{ clientX: fromX, clientY: fromY }] })
    instance.swipeEnd({ changedTouches: [{ clientX: toX, clientY: toY }] })
  }
  assert.equal(instance.data.feedMode, 'people')
  swipe(280, 120, 400, 402)
  assert.equal(instance.data.feedMode, 'posts')
  swipe(120, 280, 400, 401)
  assert.equal(instance.data.feedMode, 'people')
  swipe(280, 250, 400, 620)
  assert.equal(instance.data.feedMode, 'people', '纵向滑动不应切换')
  swipe(280, 250, 400, 400)
  assert.equal(instance.data.feedMode, 'people', '位移过小不应切换')
  instance.onUnload()
})

test('内容区滑动：分类间切换，全部右滑到附近 Cos，附近 Cos 左滑到附近动态', () => {
  const instance = page()
  instance.fetchFeed = () => {}
  instance.loadPeople = () => {}
  instance.setData({ feedMode: 'posts', activeCategory: '日常' })
  const swipe = (fromX, toX, fromY, toY) => {
    instance.categorySwipeStart({ touches: [{ clientX: fromX, clientY: fromY }] })
    instance.categorySwipeEnd({ changedTouches: [{ clientX: toX, clientY: toY }] })
  }
  swipe(280, 120, 400, 401)
  assert.equal(instance.data.activeCategory, '散步')
  swipe(120, 280, 400, 400)
  assert.equal(instance.data.activeCategory, '日常')
  swipe(120, 280, 400, 400)
  assert.equal(instance.data.activeCategory, '全部')
  swipe(120, 280, 400, 400)
  assert.equal(instance.data.feedMode, 'people', '全部继续右滑应切到附近 Cos')
  swipe(280, 120, 400, 400)
  assert.equal(instance.data.feedMode, 'posts', '附近 Cos 左滑应切到附近动态')
  instance.setData({ activeCategory: '全部' })
  swipe(280, 120, 400, 620)
  assert.equal(instance.data.feedMode, 'posts', '纵向滑动不应切换')
  assert.equal(instance.data.activeCategory, '全部', '纵向滑动不应切换分类')
  instance.onUnload()
})

import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { resolve, join } from 'node:path'
import { mkdirSync, writeFileSync, rmdirSync, readFileSync, statSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { strict as assert } from 'node:assert'
import { startCaptureServer } from '../src/main/capture-server.js'
import { asrConfig, captureStatus, enqueueCaptureRequest, modelContext } from '../src/main/runtime.js'
import { listNotes, updateNote } from '../src/core/query/threads.js'
import { openDb } from '../src/core/db/db.js'
import { db, initDb } from '../src/main/state.js'
import { maintainLibrary } from '../src/main/backup.js'
import { registerMainIpc } from '../src/main/ipc.js'
import { patchSettings, publicSettings, saveConnection, deleteConnection } from '../src/main/settings.js'
import { IPC } from '../src/shared/protocol.js'
import { loadStarterPack } from '../src/core/starter-pack.js'
import { kgHome, settingsPath, dbPath } from '../src/core/util/paths.js'

async function verify() {
  assert.equal(kgHome(), join(__dirname, 'library'))
  assert.match(__dirname, /loci-interactions-/)
  assert.equal(app.commandLine.getSwitchValue('user-data-dir'), join(__dirname, 'profile'))
  for (const name of ['use-mock-keychain','no-first-run','no-default-browser-check'])
    assert.ok(app.commandLine.hasSwitch(name))
  initDb()
  await maintainLibrary(db, kgHome())
  patchSettings({ demoMode: true, autoTranslate: false, autoLink: false, theme: 'light' })
  loadStarterPack(db)
  const { id } = db.get<{id: string}>('SELECT id FROM source LIMIT 1')!
  registerMainIpc(() => {})
  // Delay delivery while the real settings writer encounters a blocked temporary path.
  let settingWrites = 0
  ipcMain.removeHandler(IPC.saveSettings)
  ipcMain.handle(IPC.saveSettings, async (_event, patch) => {
    settingWrites++
    await delay(350)
    return patchSettings(patch)
  })
  const win = new BrowserWindow({
    width: 900, height: 740, show: false, useContentSize: true,
    webPreferences: {
      preload: resolve('dist/main/preload.cjs'), contextIsolation: true,
      sandbox: false, nodeIntegration: false, backgroundThrottling: false,
    },
  })
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['https://*/*','http://*/*'] },
    (_request, respond) => respond({ cancel: true }))
  const js = async (expr: string) => {
    try { return await win.webContents.executeJavaScript(expr, true) }
    catch (error) { throw new Error(`界面脚本失败，位置 ${expr.slice(0,160)}`, { cause:error }) }
  }
  const wait = async (expr: string, timeout = 9000) => {
    const start = Date.now()
    while (!(await js(expr))) {
      if (Date.now() - start > timeout) throw new Error('等待超时 ' + expr)
      await delay(30)
    }
  }
  const shot = async (name: string, window = win) => {
    if (window.isDestroyed()) throw new Error('截图前窗口已关闭')
    if (!process.env.KG_INTERACTION_SHOTS) return
    const dest = resolve('.tmp/interaction-check/shots')
    mkdirSync(dest, { recursive: true })
    await delay(250)
    writeFileSync(join(dest, name + '.png'), (await window.webContents.capturePage()).toPNG())
  }
  const failures: string[] = []
  let passed = 0
  const check = (name: string, ok: unknown) => {
    if (!ok) failures.push(name)
    else passed++
    console.log((ok ? 'PASS ' : 'FAIL ') + name)
  }
  const demo = saveConnection({
    name: 'sandbox', provider: 'alibaba', apiKey: 'local-test-only', baseUrl: 'http://127.0.0.1:1/compatible-mode/v1',
  }).connections.find(item => item.name === 'sandbox')!
  check('已配置连接时演示模式也不提供文本、向量和转写凭据',
    demo.usable && !asrConfig() && !modelContext().runtime.connections.length)
  patchSettings({ demoMode: false })
  check('退出演示后原来配置的连接仍在，不发起请求',
    modelContext().runtime.connections.some(c=>c.name==='sandbox') && asrConfig()?.baseUrl === 'http://127.0.0.1:1/compatible-mode/v1')
  patchSettings({ demoMode: true })
  deleteConnection(demo.id)
  await win.loadFile(resolve('dist/renderer/index.html'))
  await wait("document.querySelector('.sidebar')")
  await js(`
    window.missed = []
    window.addEventListener('unhandledrejection', e => missed.push(String(e.reason)))
    window.addEventListener('error', e => missed.push(e.message))
    window.$ = selector => document.querySelector(selector)
    window.btn = (name, parent = document) => parent && [...parent.querySelectorAll('button')]
      .find(b => b.textContent.trim() === name && b.getClientRects().length)
    window.fill = (element,value) => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element,value)
      element.dispatchEvent(new Event('input', { bubbles: true }))
    }
    window.press = (element,key) => element.dispatchEvent(new KeyboardEvent('keydown',{ key, bubbles: true, cancelable: true }))
    window.refused = async promise => {
      try { const result = await promise; return result === false || result?.ok === false }
      catch { return true }
    }
    window.fixture = ${JSON.stringify(id)}
  `)
  // Hidden windows on macOS update activeElement but omit focus/blur. Exercise Chromium's real focus path.
  win.webContents.debugger.attach('1.3')
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  async function mouse(type:'mousePressed'|'mouseReleased'|'mouseMoved', x:number, y:number) {
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type, x, y, button:'left', buttons:type === 'mouseReleased' ? 0 : 1, clickCount:type==='mouseMoved' ? 0 : 1,
    })
    await delay(45)
  }
  const aligned = `(() => {
    const sidebar = $('.sidebar').getBoundingClientRect()
    const main = $('.main').getBoundingClientRect()
    return sidebar.left === 0 && sidebar.top === 0 && main.top === 0 && Math.abs(sidebar.right - main.left) < 1
      && Math.abs(main.right - innerWidth) < 1 && Math.abs(main.bottom - innerHeight) < 1
  })()`
  check('侧栏与正文在同一行且填满窗口', await js(aligned))
  for (let i = 0; i < 15; i++) await js("press($('.rail-grip'),'ArrowRight')")
  await delay(180)
  check('侧栏读数与实际宽度一致', await js("Math.abs(Number($('.rail-grip').ariaValueNow)-$('.sidebar').getBoundingClientRect().width) <= 1"))
  await js("$('.rail-grip').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))")
  await js("press($('.rail-grip'),'Home')")
  await wait("Number($('.rail-grip').ariaValueNow)===200")
  await js("press($('.rail-grip'),'End')")
  await wait("$('.rail-grip').ariaValueNow===$('.rail-grip').ariaValueMax")
  check('侧栏键盘可以到达宽度上下限', await js("Math.abs($('.sidebar').getBoundingClientRect().width-Number($('.rail-grip').ariaValueMax))<1"))
  await js("$('.rail-grip').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))")
  await delay(240)
  const rail = await js(`(()=>{const r=$('.rail-grip').getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2, width:$('.sidebar').getBoundingClientRect().width}})()`)
  await mouse('mousePressed',rail.x,rail.y)
  await mouse('mouseMoved',rail.x-12,rail.y)
  check('侧栏跟随指针移动 12 像素', Math.abs(await js("$('.sidebar').getBoundingClientRect().width") - rail.width+12)<1)
  await js("press(document.activeElement,'Escape')")
  await mouse('mouseReleased',rail.x-12,rail.y)
  check('中断拖动还原侧栏位置', Math.abs(await js("$('.sidebar').getBoundingClientRect().width") - rail.width)<1)
  await js("$('.sidebar-search').focus();$('.sidebar-search').click()")
  await wait("document.activeElement.matches('.palette-input')")
  await js("$('.palette-input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true}))")
  check('搜索输入法组词期间不执行命令',await js("document.activeElement.matches('.palette-input') && !!$('.palette-backdrop')"))
  await js("$('.palette-input').dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true,cancelable:true}))")
  check('全局搜索反向 Tab 在弹窗内循环', await js("document.activeElement===[...document.querySelectorAll('.command-row')].at(-1)"))
  await js("press(document.activeElement,'Tab')")
  check('搜索末项 Tab 返回输入框', await js("document.activeElement.matches('.palette-input')"))
  await js("fill($('.palette-input'),'判断')")
  await wait("$('.palette-source-open')")
  check('搜索资料使用独立可聚焦的来源和段落按钮', await js(`!$('.palette [role=option]') &&
    $('.palette-source-open').matches('button:enabled') && !$('.palette-source-open button')`))
  await js("btn('今天',$('.palette-time-filters')).click()")
  check('时间筛选准确反馈选中状态',await js("btn('今天',$('.palette-time-filters')).getAttribute('aria-pressed')==='true'"))
  await js("$('.palette-input').focus()")
  await js("press(document.activeElement,'Escape')")
  await wait("!$('.palette-backdrop')")
  check('关闭搜索回到触发位置',await js("document.activeElement.matches('.sidebar-search')"))
  await js("window.kg.saveNote({title:'笔记甲',body:'原文摘录'})")
  await js("$('.sidebar [data-label=笔记]').click()")
  await wait("$('.notes-search') && $('.note-row-head')")
  await js("fill($('.notes-search'),'无匹配的关键词')")
  await wait("!$('.note-row-head')")
  await js("btn('新建笔记').click()")
  await wait("!btn('新建中…')")
  await delay(180)
  check('筛选时新建笔记可见并获得焦点', await js("!!$('.note-edit') && $('.note-edit').contains(document.activeElement)"))
  await js("fill($('.note-edit textarea'),'切换页面仍应保留的摘录')")
  await js("$('.sidebar [data-label=今天]').click()")
  await wait("$('.quick-capture-input')")
  await js("$('.sidebar [data-label=笔记]').click()")
  await wait("$('.note-row-head')")
  await js("$('.note-row-head').click()")
  await wait("btn('继续编辑')")
  await js("btn('继续编辑').click()")
  await wait("$('.note-edit textarea')")
  check('切页后继续编辑恢复笔记', await js("$('.note-edit textarea').value === '切换页面仍应保留的摘录'"))
  await js("btn('保存',$('.note-edit')).click()")
  await wait("$('.note-saved')")
  check('笔记保存后清理临时副本', await js("!Object.keys(sessionStorage).some(k=>k.startsWith('kg.edit.note.'))"))
  await shot('notes')
  const modelFixture = saveConnection({
    name: 'catalog', provider: 'openai-compatible', apiKey: 'local-placeholder',
    baseUrl: 'http://127.0.0.1:1/v1',
    models: Array.from({length:400}, (_,index) => 'sample-text-'+String(index+1).padStart(3,'0')),
  }).connections.find(c=>c.name==='catalog')!
  await js("$('.sidebar [data-label=设置]').click()")
  await wait("$('.settings-index') && $('[aria-label=\"toggle auto translate\"]')")
  mkdirSync(settingsPath() + '.tmp')
  await js(`$('[aria-label="toggle auto translate"]').click()`)
  check('保存中禁用重复提交', await js(`$('[aria-label="toggle auto translate"]').disabled`))
  await wait("$('.settings-save-error')")
  check('保存失败后开关与磁盘一致', await js(`$('[aria-label="toggle auto translate"]').ariaChecked`) === 'false')
  check('写入报错不挤压主布局', await js(aligned + " && $('.main').scrollWidth <= $('.main').clientWidth + 1"))
  await shot('error')
  await js("btn('研究与订阅').click()")
  await wait(`$('.settings-block:not([hidden]) input[type=password]')`)
  await js(`fill($('.settings-block:not([hidden]) input[type=password]'),'test-only-input')`)
  await js("btn('保存 Key').click()")
  await delay(570)
  check('保存失败后保留输入且不显示已配置', await js(`$('.settings-block:not([hidden]) input[type=password]').value === 'test-only-input' && !btn('清除 Key')`))
  rmdirSync(settingsPath() + '.tmp')
  const stored = JSON.parse(readFileSync(settingsPath(), 'utf8'))
  check('写入失败不污染设置缓存', !publicSettings().searchKeyConfigured && publicSettings().autoTranslate === stored.autoTranslate)
  await js("btn('阅读与外观').click()")
  await js(`$('[aria-label="toggle auto translate"]').click()`)
  await delay(580)
  check('设置可重试且写入成功', publicSettings().autoTranslate && await js("!$('.settings-save-error')"))
  await js("btn('深色').click()")
  await wait("document.documentElement.dataset.theme==='dark'")
  await js("$('.activity-trigger').click()")
  await wait("$('.activity-panel')")
  check('深色操作记录没有超出窗口', await js(`(()=>{const r=$('.activity-panel').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth})()`))
  await shot('activity-dark')
  await js("press($('.activity-panel'),'Escape')")
  await wait("!$('.activity-panel') && !btn('浅色').disabled")
  await js("btn('浅色').click()")
  await wait("document.documentElement.dataset.theme==='light'")
  await js("btn('模型与服务').click()")
  await wait("$('.model-dropdown .ui-select-trigger')")
  await js(`window.modelButton = $('.model-dropdown .ui-select-trigger')
    modelButton.scrollIntoView({block:'center',behavior:'instant'})
    modelButton.focus()
    press(modelButton,'ArrowDown')`)
  await wait("document.activeElement.matches('.model-dropdown input')")
  check('400 个模型可从键盘展开，焦点进入搜索框',await js("document.querySelectorAll('.model-results [role=option]').length===401"))
  await js(`window.queryModel = document.activeElement
    fill(queryModel,'TEXT 397')`)
  await wait("document.querySelectorAll('.model-results [role=option]').length===1")
  check('多词搜索和大小写匹配准确', await js("$('.model-results [role=option]').textContent.includes('sample-text-397')"))
  await shot('model-search')
  await js(`queryModel.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}))
    void 0`)
  check('候选词组字时回车不提交模型', await js("document.activeElement === queryModel"))
  await js("press(queryModel,'Enter')")
  await wait("document.activeElement === modelButton && modelButton.textContent.includes('sample-text-397')")
  await js("btn('保存模型配置').click()")
  await wait("btn('保存模型配置').disabled")
  await js(`modelButton.click()`)
  await wait("document.activeElement.matches('.model-dropdown input')")
  await js("fill(document.activeElement,'text398')")
  await wait("document.querySelectorAll('.model-results [role=option]').length===1")
  await js("press(document.activeElement,'Enter')")
  await wait("!btn('保存模型配置').disabled && modelButton.textContent.includes('sample-text-398')")
  check('迟到的保存回执不把新模型标成已保存',publicSettings().fastModel==='catalog:sample-text-397' &&
    await js(`btn('保存模型配置').parentElement.textContent.includes('尚未保存') && !btn('保存模型配置').parentElement.textContent.includes('已保存')`))
  await js("btn('保存模型配置').click()")
  await wait("btn('保存模型配置').parentElement.textContent.includes('已保存')")
  check('重新保存后界面模型选择与磁盘一致',publicSettings().fastModel==='catalog:sample-text-398' &&
    JSON.parse(readFileSync(settingsPath(),'utf8')).fastModel==='catalog:sample-text-398')
  deleteConnection(modelFixture.id)
  await js("btn('自动周报').click()")
  await wait("$('.settings-block:not([hidden]) .ui-number input')")
  await js(`
    window.weekInput = $('.settings-block:not([hidden]) .ui-number input')
    window.numberEvents = []
    for (const name of ['focus','blur','input','keydown','focusout'])
      weekInput.addEventListener(name, e=>numberEvents.push(name + ':' + e.target.value))
    weekInput.focus()
    fill(weekInput,'17')
    void 0
  `)
  const writesBefore = settingWrites
  await js("press(weekInput,'Enter')")
  await delay(960)
  console.log('NUMBER', settingWrites-writesBefore,publicSettings().weeklyBriefHour,await js('({focus:document.hasFocus(), disabled:weekInput.disabled, active:document.activeElement === weekInput, value:weekInput.value,events:numberEvents})'))
  check('数字输入回车只触发一次真实提交', settingWrites - writesBefore === 1 && publicSettings().weeklyBriefHour === 17)
  check('数字输入经过真实的聚焦和失焦事件', await js("numberEvents.some(e=>e.startsWith('focus:')) && numberEvents.some(e=>e.startsWith('blur:'))"))
  await js("weekInput.focus(); fill(weekInput,'')")
  await js("weekInput.blur()")
  await delay(450)
  check('清空数字输入时恢复上次确认值', publicSettings().weeklyBriefHour === 17 && await js("weekInput.value==='17'"))
  await js("$('.settings-block:not([hidden]) .ui-select-trigger').click()")
  await wait("$('.ui-select-popover')")
  await js("press($('.ui-select-trigger[aria-expanded=true]'),'End')")
  check('下拉框 End 定位末项', await js("$('.ui-select-popover .highlighted') === [...document.querySelectorAll('.ui-select-popover [role=option]')].at(-1)"))
  await shot('select')
  await js("press($('.ui-select-trigger[aria-expanded=true]'),'Escape')")
  await wait("!$('.ui-select-popover')")
  await js("$('.sidebar [data-label=主题]').click()")
  await wait("btn('看关系图')")
  await js("btn('看关系图').click()")
  await wait("$('.topic-graph')")
  await js(`
    window.graph = $('.topic-graph')
    graph.scrollIntoView({block:'center',behavior:'instant'})
  `)
  await delay(420)
  await js(`
    window.world = () => graph.firstElementChild.getScreenCTM()
    window.point = new DOMPoint(332, 275)
    window.beforeZoom = point.matrixTransform(world())
    graph.dispatchEvent(new WheelEvent('wheel',{deltaY:-80, clientX:beforeZoom.x, clientY:beforeZoom.y, cancelable:true}))
  `)
  await delay(200)
  console.log('ZOOM_DELTA', await js("({ x: point.matrixTransform(world()).x-beforeZoom.x, y:point.matrixTransform(world()).y-beforeZoom.y, scale:world().a, transform:graph.firstElementChild.getAttribute('transform') })"))
  check('非中心缩放保持指针下内容不动', await js("Math.hypot(point.matrixTransform(world()).x-beforeZoom.x,point.matrixTransform(world()).y-beforeZoom.y)<2"))
  check('图谱小窗标签实际字号至少 12 像素', await js(`[...graph.querySelectorAll('text')].length>=2 &&
    [...graph.querySelectorAll('text')].every(t=>parseFloat(getComputedStyle(t).fontSize)*t.getScreenCTM().a>=12)`))
  await shot('graph')
  await js("btn('重置',$('.topic-graph-controls')).click()")
  await delay(340)
  await js("window.initialScale=world().a; $('[aria-label=放大]').click()")
  await js("$('[aria-label=缩小]').click()")
  await delay(340)
  check('放大再缩小回到相同倍率', await js("Math.abs(world().a-initialScale)<0.0001"))
  const dragFrom = await js(`(()=>{ const b=graph.getBoundingClientRect(); return {x:b.left+b.width*.33, y:b.top+b.height*.25, e:world().e, f:world().f} })()`)
  await mouse('mousePressed',dragFrom.x,dragFrom.y)
  await mouse('mouseMoved',dragFrom.x+47,dragFrom.y+23)
  check('图谱拖动跟手，偏差小于 2 像素', Math.hypot(await js("world().e")-dragFrom.e-47,await js("world().f")-dragFrom.f-23)<2)
  await js("press(document.activeElement,'Escape')")
  await mouse('mouseReleased',dragFrom.x+47,dragFrom.y+23)
  check('图谱撤销拖动回到原点', Math.hypot(await js("world().e")-dragFrom.e,await js("world().f")-dragFrom.f)<1)
  await js("graph.querySelector('text').dispatchEvent(new MouseEvent('click',{bubbles:true}))")
  await wait("$('.atlas-info .peek-text')")
  await js("graph.querySelectorAll('text')[1].dispatchEvent(new MouseEvent('click',{bubbles:true}))")
  await wait("$('.atlas-info .route')?.textContent.includes('→')")
  check('可直接点选两个题签查找关联路径', await js("graph.querySelectorAll('[aria-pressed=true]').length===2"))
  await shot('path')
  await js("$('[aria-label=关闭主题详情]').click()")
  await wait("!$('.atlas-info')")
  check('关闭主题详情后焦点回到图谱',await js("document.activeElement===graph"))
  await js("$('.sidebar [data-label=资料]').click()")
  await wait("$('.inbox-row')")
  await js("$('.inbox-row').focus();press($('.inbox-row'),' ')")
  await wait("$('.peek')?.contains(document.activeElement)")
  await js("press(document.activeElement,'Escape')")
  await wait("!$('.peek')")
  check('预览关闭后原条目重新获得焦点',await js("document.activeElement===$('.inbox-row') && !$('.app').inert"))
  await js("$('.inbox-row').click()")
  await wait("btn('原文',$('.item-view-mode'))")
  await js("btn('原文',$('.item-view-mode')).click()")
  await wait("btn('编辑原文',$('.item-edit-actions'))")
  await wait("$('.item-passages-reader .item-passage-text')")
  await js(`
    window.passage = $('.item-passages-reader .item-passage')
    window.passageText = passage.querySelector('.item-passage-text')
    window.actionStrip = passage.querySelector('.item-passage-actions')
    passage.scrollIntoView({block:'center',behavior:'instant'})
    void 0
  `)
  await delay(300)
  const passageAt = await js("passageText.getBoundingClientRect().toJSON()")
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
    type:'mouseMoved', x:Math.round(passageAt.x+40), y:Math.round(passageAt.y+16), buttons:0,
  })
  await wait("getComputedStyle(actionStrip).opacity==='1'")
  await shot('passage-hover')
  const stripFree = `(() => {
    const area=actionStrip.getBoundingClientRect()
    const overlap = box => box.right>area.left && box.left<area.right && box.top<area.bottom && box.bottom>area.top
    const visible = [...document.querySelectorAll('.item-passage-actions')].filter(el=>getComputedStyle(el).visibility==='visible')
    return visible.length===1 && area.right<=innerWidth && area.top>=0 && area.bottom<=innerHeight &&
      ![...document.querySelectorAll('.item-passage-text,.item-passage-translation')].some(el=>overlap(el.getBoundingClientRect()))
  })()`
  check('段落悬停工具不覆盖当前或相邻正文', await js(stripFree))
  check('悬停前后原文位置和行宽不变',await js(`Math.abs(passageText.getBoundingClientRect().width-${passageAt.width})<0.5 &&
    Math.abs(passageText.getBoundingClientRect().y-${passageAt.y})<0.5`))
  await js("passage.focus({preventScroll:true});actionStrip.querySelector('button').focus({preventScroll:true})")
  check('键盘可访问全部段落操作且没有遮挡',await js(`actionStrip.contains(document.activeElement) &&
    [...actionStrip.querySelectorAll('button')].length===4 && (${stripFree})`))
  await js("btn('编辑原文',$('.item-edit-actions')).click()")
  await wait("$('.item-edit-panel textarea')===document.activeElement")
  await js("fill($('.item-edit-panel textarea'),'切页后仍要保留的原文修改')")
  await js("btn('要点',$('.item-view-mode')).click()")
  await wait("!$('.item-edit-panel')")
  await js("btn('原文',$('.item-view-mode')).click()")
  await wait("btn('继续编辑原文',$('.item-edit-actions'))")
  await js("btn('继续编辑原文',$('.item-edit-actions')).click()")
  await wait("$('.item-edit-panel textarea')")
  check('切换原文和要点可恢复正文修改', await js("$('.item-edit-panel textarea').value==='切页后仍要保留的原文修改' && !$('.reader-dock')"))
  await shot('source-edit')
  await js("btn('放弃修改',$('.item-edit-panel')).click()")
  await wait("btn('确认放弃')")
  check('放弃修改前需要明确确认', await js("btn('继续编辑',$('.item-edit-panel')) && $('.item-edit-panel textarea').value.includes('保留')"))
  await js("btn('继续编辑',$('.item-edit-panel')).click()")
  await js("btn('保存',$('.item-edit-panel')).click()")
  await wait("!$('.item-edit-panel') && btn('编辑原文',$('.item-edit-actions'))")
  check('保存正文落库后移除草稿', db.get("SELECT id FROM source WHERE body_override='切页后仍要保留的原文修改'") &&
    await js("!Object.keys(sessionStorage).some(key=>key.startsWith('kg.edit.source.'))"))
  await js("window.received = []; window.unsubscribe = kg.onOperation(item=>received.push(item)); void 0")
  await js("kg.work('tasks',{action:'pause'})")
  db.raw.exec(`CREATE TEMP TRIGGER fail_collection BEFORE INSERT ON capture_task WHEN NEW.label='模拟失败'
    BEGIN SELECT RAISE(ABORT,'模拟批次写入失败'); END;`)
  const rejected = await js(`refused(kg.runCollectionImport([
    {url:'https://batch.invalid/one',title:'一条记录'}, {url:'https://batch.invalid/two',title:'模拟失败'},
  ]))`)
  db.raw.exec('DROP TRIGGER fail_collection')
  check('导入中途失败不会留下部分任务', rejected && !db.get('SELECT id FROM capture_task') &&
    await js('kg.jobState().then(s=>!s.pending.length)'))
  if (db.get('SELECT id FROM capture_task')) await js("kg.work('tasks',{action:'cancelPending'})")
  const imported = await js(`window.batchUpdates=0; window.endUpdates=kg.onJobs(()=>batchUpdates++)
    window.collection=Array.from({length:18},(_,i)=>({url:'https://batch.invalid/'+i,title:'虚拟资料 '+i,status:'unread'}))
    kg.runCollectionImport([...collection, collection[0], {url:'https://batch.invalid/other',status:'archived'}],true)`)
  check('收藏只排入唯一的未读项且只推送一次',imported.queued===18 && imported.skipped===1 && await js('batchUpdates===1'))
  const duplicate = await js("kg.runCollectionImport(collection)")
  check('同一批次重复提交不复制排队任务',duplicate.queued===0 &&
    db.get<{n:number}>('SELECT COUNT(*) n FROM capture_task')?.n===18)
  await js("endUpdates();kg.work('tasks',{action:'cancelPending'})")
  await js("$('.sidebar [data-label=今天]').click()")
  await wait("$('.quick-capture-input')")
  await js("fill($('.quick-capture-input'),'临时队列测试，验证排队不等于完成。')")
  await js("btn('存下',$('.quick-capture')).click()")
  await wait("$('.quick-capture [role=status]')?.textContent.includes('暂停')")
  check('队列暂停时不提前宣称资料已入库', await js("!$('.quick-capture').textContent.includes('保存成功')") &&
    !!db.get('SELECT id FROM capture_task'))
  await js("$('.activity-trigger').click()")
  await wait("$('.activity-jobs') && $('.activity-panel').contains(document.activeElement)")
  check('操作记录显示实际暂停状态', await js("$('.activity-jobs').textContent.includes('暂停')"))
  await shot('queue')
  await js("press(document.activeElement,'Escape')")
  await wait("!$('.activity-panel')")
  check('退出记录后焦点回到触发按钮', await js("document.activeElement === $('.activity-trigger')"))
  await js("kg.work('tasks',{action:'cancelPending'})")
  await wait("!$('.quick-capture [role=status]')")
  check('取消排队释放暂存任务', !db.get('SELECT id FROM capture_task'))
  await js("kg.work('tasks',{action:'resume'})")
  await js("kg.ingest({kind:'text',text:'测试数据中没有需要联网的内容。学习一门新技能需要反复练习，间隔复习可以帮助巩固记忆。'}).then(r=>{window.testId=r.jobId})")
  await wait("kg.jobState().then(s=>s.finished.some(j=>j.id===testId && j.status==='done'))", 30000)
  check('本地演示采集到账且不留队列行', !db.get('SELECT id FROM capture_task') && await js("kg.jobState().then(s=>s.finished.find(j=>j.id===testId).saved===1)"))
  await js("kg.ingest({kind:'text',text:'测试数据中没有需要联网的内容。学习一门新技能需要反复练习，间隔复习可以帮助巩固记忆。'}).then(r=>{window.testId=r.jobId})")
  await wait("kg.jobState().then(s=>s.finished.some(j=>j.id===testId))", 30000)
  check('重复采集不重复计数', await js("kg.jobState().then(s=>s.finished.find(j=>j.id===testId).duplicates===1)"))
  await js("kg.ingest({kind:'file',path:'/not-present/loci-test-only-missing.pdf'}).then(r=>{window.testId=r.jobId})")
  await wait("kg.jobState().then(s=>s.finished.some(j=>j.id===testId && j.status==='failed'))", 10000)
  await js("$('.activity-trigger').click()")
  await wait("$('.activity-jobs')?.textContent.includes('失败')")
  await shot('activity')
  await js("$('.activity-jobs').click()")
  await wait("$('.job-panel') && btn('重试',$('.job-panel'))")
  await js("btn('暂停队列').click()")
  await wait("btn('继续队列')")
  await js("btn('重试',$('.job-panel')).click()")
  await wait("btn('取消',$('.job-panel'))")
  check('失败项重试只排队一次', await js("kg.jobState().then(s=>s.pending.length===1 && s.pending[0].id===testId)"))
  await js("btn('取消',$('.job-panel')).click()")
  await wait("!btn('取消',$('.job-panel'))")
  await js("btn('继续队列').click()")
  await wait("btn('暂停队列')")
  await js("kg.work('tasks',{action:'resume'})")
  check('队列已运行时再次继续不报新操作成功',await js("received.some(e=>e.phase==='skipped' && e.detail==='队列状态未变化')"))
  await js(`(async () => {
    await kg.work('tasks',{action:'pause'})
    window.groupIds = []
    for (let i=0;i<3;i++) {
      const data = await kg.ingest({kind:'text',text:'第'+i+'份笔记讨论间隔复习如何帮助学生记住新学的知识。'})
      groupIds.push(data.jobId)
    }
    window.frames = []
    window.endFrames = kg.onJobs(s=>frames.push(s))
  })()`)
  await wait("btn('收起',$('.job-panel')) && btn('继续队列')")
  await js("btn('收起',$('.job-panel')).click()")
  await wait("btn('展开',$('.job-panel'))")
  await js("kg.work('tasks',{action:'resume'})")
  await wait("kg.jobState().then(s=>groupIds.every(id=>s.finished.some(j=>j.id===id)))", 30000)
  await js("endFrames();void 0")
  await delay(120)
  check('连续三项实际任务完成后保持用户选择的收起状态',await js("!!btn('展开',$('.job-panel'))"))
  check('进度与当前任务一致，空闲时不会残留',await js(`groupIds.every(id=>frames.some(f=>f.running?.id===id)) &&
    frames.every(f=>f.running || !f.progress) && !frames.at(-1).running && !frames.at(-1).pending.length`))
  await js("btn('展开',$('.job-panel'))?.click()")
  check('采集记录不包含原文和路径', await js("!JSON.stringify(received).includes('临时队列测试') && !$('.activity-trigger').textContent.includes('loci-test-only')"))
  await js("window.answers=[];window.offAsk=kg.onAskEvent(e=>answers.push(e));void 0")
  const answerId = await js("kg.askInScope('什么是学习？',{sourceId:fixture})")
  await wait(`answers.some(e=>e.seq===${answerId} && e.type==='done')`, 10000)
  check('按本地检索实际结果标注回答来源', await js(`answers.find(e=>e.seq===${answerId} && e.type==='done').origin ===
    (answers.find(e=>e.seq===${answerId} && e.type==='evidence').claims.length ? 'evidence' : 'empty')`))
  check('回答完成后先写两条研究消息再反馈', await js(`kg.thread(answers.find(e => e.seq===${answerId} && e.type==='done').threadId).then(r=>r?.messages.length===2)`))
  check('结束后中止不报告成功', await js(`kg.cancelAsk(${answerId}).then(ok=>!ok)`))
  const threadCount = () => db.get<{n:number}>('SELECT COUNT(*) n FROM qa_thread')!.n
  const beforeAsk = threadCount()
  db.raw.exec(`CREATE TEMP TRIGGER fail_message BEFORE INSERT ON qa_message WHEN NEW.role='assistant'
    BEGIN SELECT RAISE(ABORT,'模拟历史记录写入失败'); END;`)
  const partialId = await js("kg.askInScope('什么是间隔复习？',{sourceId:fixture})")
  await wait(`answers.some(e=>e.seq===${partialId} && e.type==='done')`, 10000)
  db.raw.exec('DROP TRIGGER fail_message')
  check('问答写入失败不会留下空对话', threadCount() === beforeAsk)
  check('生成答案和写入记录的结果相互独立', await js("received.some(e=>e.phase==='partial' && e.detail.includes('未写入研究记录'))"))
  await js("offAsk(); void 0")
  await wait("document.querySelectorAll('.inbox-check').length>1")
  await js("[...document.querySelectorAll('.inbox-check')].slice(0,2).forEach(b=>b.click())")
  await wait("btn('写成文章') && !btn('写成文章').disabled")
  await js("btn('写成文章').click()")
  await wait("btn('直接写正文')")
  db.raw.exec(`CREATE TEMP TRIGGER fail_save BEFORE INSERT ON writing_draft
    BEGIN SELECT RAISE(ABORT,'模拟草稿写入失败'); END;`)
  await js("btn('直接写正文').click()")
  await wait("$('.write-editor-input')")
  await js("fill($('.write-editor-input'),'书写时遇到断开，仍然保留最新内容')")
  await wait("btn('重试保存')")
  check('写作保存失败时保留本机副本', await js("Object.keys(localStorage).some(k=>k.startsWith('kg.writeDraft:') && localStorage[k].includes('保留最新内容'))"))
  await shot('draft-error')
  db.raw.exec('DROP TRIGGER fail_save')
  await js(`kg.work('putDraft',{key:'kg.writeDraft:PRIVATE-other',value:JSON.stringify({version:1,draft:{markdown:'其他稿件'}})})`)
  check('保存另一篇草稿不消除当前失败状态',await js("$('.activity-trigger').textContent.includes('保存草稿 · 失败')"))
  await js("kg.work('putDraft',{key:'kg.writeDraft:PRIVATE-other',value:null})")
  await js("btn('重试保存').click()")
  await wait("!btn('重试保存') && $('.write-view').textContent.includes('已保存到资料库')")
  check('重试写入的是刚编辑的正文', db.get("SELECT key FROM writing_draft WHERE payload LIKE '%保留最新内容%'"))
  check('同一篇草稿重试成功后侧栏同步清除失败',await js("!$('.activity-trigger').textContent.includes('保存草稿 · 失败')"))
  check('重试结果按草稿区分且不包含草稿标识',await js(`!JSON.stringify(received).includes('PRIVATE-other') &&
      new Set(received.filter(e=>e.operation==='putDraft' && e.title==='保存草稿').map(e=>e.target)).size>=2`))
  await js("btn('素材').click()")
  await wait("$('.write-materials input')")
  check('打开素材搜索后输入框可直接打字', await js("document.activeElement === $('.write-materials input')"))
  await js("fill($('.write-materials input'),'标准')")
  await wait("btn('插入',$('.write-material-list'))")
  await js("fill($('.write-materials input'),'zzqempty1234567890')")
  check('更换关键词立即移除旧的可插入引用',await js("!btn('插入',$('.write-material-list')) && !$('.write-materials').textContent.includes('没有找到')"))
  await wait("$('.write-materials').textContent.includes('没有找到')")
  await js("fill($('.write-materials input'),'标准')")
  await wait("btn('插入',$('.write-material-list'))")
  await js("kg.searchMaterials('标准').then(items=>{window.material=items[0]})")
  await shot('material-search')
  const beforeInsert = await js("$('.write-editor-input').value")
  await js("kg.deleteResource(material.sourceId)")
  await js("btn('插入',$('.write-material-list')).click()")
  await wait("btn('重新搜索',$('.write-materials'))")
  check('原文移走后插入前再次核对，未污染手稿', await js("$('.write-editor-input').value")===beforeInsert &&
    await js("kg.searchMaterials('标准').then(items=>!items.some(item=>item.sourceId===material.sourceId))"))
  await js("kg.restoreDeleted(material.sourceId)")
  await js("btn('重新搜索',$('.write-materials')).click()")
  await wait("btn('插入',$('.write-material-list'))")
  await js("btn('插入',$('.write-material-list')).click()")
  await wait("$('.write-editor-input').value.includes(material.quote)")
  check('恢复来源后可准确插入一次引用', await js("$('.write-editor-input').value.split('[claim:'+material.claimId+']').length===2"))
  await js("press($('.write-materials input'),'Escape')")
  check('关闭素材后归还焦点',await js("!$('.write-materials') && document.activeElement===btn('素材')"))
  await js("btn('收起',$('.write-materials'))?.click()")
  await wait("!$('.write-materials')")
  await js("btn('显示大纲').click()")
  await wait("btn('重新生成大纲') && !btn('重新生成大纲').disabled")
  await js("btn('重新生成大纲').click()")
  await wait("btn('重新生成大纲') && !btn('重新生成大纲').disabled && received.some(e=>e.title==='生成大纲' && ['done','partial','failed'].includes(e.phase))")
  check('本地大纲没有覆盖手写稿，操作记录标注未完成', await js(`received.some(e=>e.title==='生成大纲' && e.phase==='partial') &&
    $('.write-view').textContent.includes('已保留当前内容') && $('.write-editor-input')?.value.includes('保留最新内容')`))
  if (!await js("!!$('.write-editor-input')")) {
    await js("btn('直接写正文')?.click()")
    await wait("$('.write-editor-input')")
  }
  await js("fill($('.write-editor-input'),'清空时不应被自动保存复活')")
  await js("btn('清空草稿').click()")
  await wait("btn('确认清空')")
  await js("btn('确认清空').click()")
  await wait("!btn('确认清空')")
  await delay(650)
  check('清空后没有延迟写回和残留本机副本', !db.get('SELECT key FROM writing_draft') &&
    await js("!Object.keys(localStorage).some(k=>k.startsWith('kg.writeDraft:'))"))

  check('不存在的候选不会报告已更新', await js("refused(kg.ignoreDiscoveryCandidate('missing',true))"))
  check('缺失主题不能伪报已补齐', await js("kg.researchTopicGap('missing','definition').then(r=>!r.started && !!r.message)"))
  check('演示模式明确提示翻译不可用', await js("refused(kg.translateNow())"))
  check('演示模式阻止补精读', await js("kg.backfillReports(2).then(r=>!r.started && r.completed===0 && r.failed===0 && !!r.message)"))
  check('禁止无效链接触发外部程序', await js("refused(kg.openExternal('file:///not-present'))"))
  check('空输入不能入库', await js("refused(kg.ingest({kind:'text',text:'   '}))"))
  check('不存在的资料拒绝正文写入', await js("refused(kg.saveBody('missing','正文'))"))
  check('不存在的资料拒绝导读写入', await js("refused(kg.saveDigest('missing',{tldr:'摘要'}))"))
  check('不存在的资料拒绝精读写入', await js("refused(kg.saveReport('missing',{title:'标题',dek:''}))"))
  check('拒绝无效阅读位置', await js("refused(kg.saveReadingState(fixture,'missing','zh'))"))
  check('拒绝取消不存在的任务', await js("refused(kg.work('tasks',{action:'cancel',id:'missing'}))"))
  check('资料移走', await js("kg.deleteResource(fixture).then(r=>r.ok)"))
  check('移走后拒绝旧窗口保存', await js("refused(kg.saveBody(fixture,'旧内容'))"))
  check('恢复资料', await js("kg.restoreDeleted(fixture).then(r=>r.ok)"))
  check('永久删除不得误删已恢复资料', await js("refused(kg.purgeDeleted(fixture))") &&
    !!db.get('SELECT id FROM source WHERE id = ? AND removed_at IS NULL', id))
  check('无效引用不产生空反馈', await js("refused(kg.saveFeedback('source','missing',1))"))
  check('无效资料不能加入复习', await js("refused(kg.work('pin','missing'))"))
  await js("$('.sidebar [data-label=资料]').click()")
  await wait("document.querySelectorAll('.inbox-check').length>=2 && $('.inbox-list').ariaBusy==='false'")
  const activeSources = () => db.get<{n:number}>('SELECT COUNT(*) n FROM source WHERE removed_at IS NULL')!.n
  const libraryCount = () => js("$('.library-desk .head-actions .hint')?.textContent")
  check('资料总数与实际活动资料一致', (await libraryCount()) === `共 ${activeSources()} 条`)
  await js("btn('取消',$('.compare-bar'))?.click()")
  await wait("!$('.compare-bar')")
  await js("$('.inbox-check').click()")
  await wait("btn('移走',$('.compare-bar'))")
  check('选中一条时对比和写作均禁用', await js("btn('对比',$('.compare-bar')).disabled && btn('写成文章',$('.compare-bar')).disabled"))
  await js("btn('移走',$('.compare-bar')).click()")
  await wait("btn('先移走')")
  await js("document.querySelectorAll('.inbox-check')[1].click()")
  check('改变选择范围后需要重新确认移走', await js("!btn('先移走') && !!btn('移走',$('.compare-bar'))"))
  await js("btn('移走',$('.compare-bar'))?.click()")
  await wait("btn('先移走')")
  check('确认范围只有一组操作和一个取消入口', await js("document.querySelectorAll('.compare-bar button').length===2 && $('.compare-bar').textContent.includes('2 条')"))
  await wait("document.activeElement===btn('取消',$('.compare-bar'))")
  await js("press(document.activeElement,'Escape')")
  await wait("document.activeElement===btn('移走',$('.compare-bar'))")
  check('取消移走后保留选择并归还焦点',await js("$('.compare-bar').textContent.includes('2 条') && !btn('先移走')"))
  await js("btn('移走',$('.compare-bar')).click()")
  await wait("btn('先移走')")
  await shot('confirm-remove')
  const removedCount = () => db.get<{n:number}>('SELECT COUNT(*) n FROM source WHERE removed_at IS NOT NULL')!.n
  const trashBefore = removedCount()
  await js("btn('先移走').click()")
  await wait("btn('撤销',$('.undo-toast'))")
  check('批量移走确实修改两条记录',removedCount() === trashBefore + 2)
  await js("btn('撤销',$('.undo-toast')).focus()")
  await delay(12300)
  check('撤销获得键盘焦点后不被超时移除',await js("document.activeElement===btn('撤销',$('.undo-toast'))"))
  await js("btn('撤销',$('.undo-toast'))?.click()")
  await wait("!$('.undo-toast')")
  check('一次撤销准确恢复本批数据',removedCount() === trashBefore)
  await wait("$('.inbox-list').ariaBusy==='false' && !$('.compare-bar')")
  check('撤销后列表数量与数据库同步', (await libraryCount()) === `共 ${activeSources()} 条`)
  const server = await startCaptureServer({
    port: 0, token: 'test-only', status: captureStatus,
    onCapture: async request => { await delay(230); return enqueueCaptureRequest(request) },
  })
  const mobile = new BrowserWindow({ width:390, height:820, useContentSize:true, show:false,
    webPreferences: { partition:'capture-smoke', backgroundThrottling:false } })
  try {
    const base = 'http://127.0.0.1:' + server.port
    const mobileJs = (expr: string) => mobile.webContents.executeJavaScript(expr, true)
    const until = async (expr: string) => {
      for (let step=0;step<200;step++) {
        if (await mobileJs(expr)) return
        await delay(60)
      }
      throw new Error('采集入口超时 ' + expr)
    }
    await mobile.loadURL(base)
    await mobileJs(`window.byId = id=>document.getElementById(id)
      byId('text').value='未配对的笔记'
      byId('send-text').click()`)
    check('未配对时保留内容并提示输入口令', await mobileJs("!byId('pairing').hidden && byId('text').value==='未配对的笔记' && byId('pair-status').textContent.includes('填写')"))
    await mobile.loadURL(base + '/#pair=test-only')
    await until("!location.hash && document.getElementById('pairing').hidden")
    await mobileJs(`window.byId = id=>document.getElementById(id)
      byId('url').value='https://example.com/book'
      byId('text').value='来自手机的摘录。通过间隔复习，可以帮助自己巩固长期记忆。'
      byId('send-text').click()
      byId('text').value='继续编辑的下一段'`)
    check('配对后地址栏不再显示口令', await mobileJs("!location.hash && byId('send-text').disabled"))
    await until("byId('text-status').textContent.includes('已存入资料库')")
    check('上一条回执不误报新文字已提交', await mobileJs("byId('text-status').textContent.includes('当前内容尚未提交')"))
  check('手机采集后保留未提交链接和新文字', await mobileJs("byId('url').value==='https://example.com/book' && byId('text').value==='继续编辑的下一段'"))
    await shot('mobile', mobile)
    await mobileJs(`byId('text').value='来自手机的摘录。通过间隔复习，可以帮助自己巩固长期记忆。'
      byId('send-text').click()`)
    await until("byId('text-status').textContent.includes('已有相同')")
    check('手机端识别重复资料并清空本次提交', await mobileJs("!byId('text').value && !!byId('url').value"))
    // Exercise the actual popup, substituting the host port and the unavailable chrome.* APIs.
    const markup = readFileSync('extension/popup.html','utf8').split('<body>')[1]!.split('</body>')[0]
    const css = readFileSync('extension/popup.css','utf8')
    const popupScript = readFileSync('extension/popup.js','utf8').replace('http://127.0.0.1:47821',base)
    await mobileJs(`document.head.innerHTML='<style>'+${JSON.stringify(css)}+'</style>'
      document.body.innerHTML=${JSON.stringify(markup)}
      window.chrome ||= {}
      window.chrome.tabs = { query:async()=>[{id:1,title:'阅读和记忆的关系',url:'https://example.com/reader'}] }
      window.chrome.scripting = { executeScript: async()=>[{result:'来自手机的摘录。通过间隔复习，可以帮助自己巩固长期记忆。'}] }
      window.testStore = {}
      window.chrome.storage = {local:{get:async()=>testStore, set:async input=>Object.assign(testStore,input)}}
      ;(()=>{${popupScript}})()`)
    await until("!byId('token-card').hidden")
    await mobileJs("byId('token-input').value='wrong';byId('token-save').click()")
    await until("!byId('token-save').disabled")
    check('扩展不会保存无效口令', await mobileJs("!testStore.captureToken && byId('save-page').disabled"))
    await mobileJs("byId('token-input').value='test-only';byId('token-save').click()")
    await until("!byId('save-selection').disabled")
    await mobileJs("byId('save-selection').click()")
    await until("byId('status').textContent.includes('已加入')")
    check('扩展等待真实任务结果后才显示最终状态', await mobileJs("!byId('status').textContent.includes('已存入')"))
    await until("byId('status').textContent.includes('已有相同')")
    await shot('extension', mobile)
  } finally {
    mobile.destroy()
    await server.close()
  }
  // Only the platform file chooser is substituted. Backup, validation and the database swap are real.
  const choose = dialog.showOpenDialog
  const backupDir = join(__dirname, 'backups')
  mkdirSync(backupDir)
  patchSettings({ autoBackupDir: backupDir })
  const file = await js("kg.backupLibrary().then(r=>r.path)")
  assert.equal(file.startsWith(backupDir + '/'), true)
  const bytes = readFileSync(file)
  const secondFile = await js("kg.backupLibrary().then(r=>r.path)")
  check('相邻两次手动备份互不覆盖', secondFile !== file && readFileSync(file).equals(bytes))
  check('备份结果显示已落盘资料数', await js("received.some(e=>e.title==='备份资料库' && e.phase==='done' && /已备份 [0-9]+ 篇资料/.test(e.detail))"))
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  try {
    const race = await js(`(async () => {
      const info = await kg.work('previewBackup',null)
      const [restored, written] = await Promise.allSettled([
        kg.restoreLibrary(info.token),
        kg.saveNote({title:'恢复期间不应显示保存成功',body:'并发编辑'})
      ])
      return [restored.status, written.status, String(written.reason || '')]
    })()`)
    console.log('RESTORE_RACE', race.slice(0, 2), 'retained', Boolean(db.get("SELECT id FROM note WHERE title='恢复期间不应显示保存成功'")))
    check('恢复期间并发写入不会成功后消失', race[0]==='fulfilled' && race[1]==='rejected' &&
      race[2].includes('正在恢复') && !db.get("SELECT id FROM note WHERE title='恢复期间不应显示保存成功'"))
    await js("$('.sidebar [data-label=设置]').click()")
    await wait("$('.settings-index') && btn('备份与恢复')")
    await js("btn('备份与恢复').click()")
    await wait("btn('从备份恢复') && !btn('从备份恢复').disabled")
    await js(`(async () => {
      sessionStorage.setItem('kg.edit.note.before', JSON.stringify({title:'恢复前的笔记',body:'草稿留在旧库旁'}))
      localStorage.setItem('kg.writeDraft:before', JSON.stringify({draft:{markdown:'待提交的本机文章'}}))
      await kg.saveNote({title:'只在归档之后创建',body:'恢复后不应混入'})
      btn('从备份恢复').focus()
      btn('从备份恢复').click()
    })()`)
    await wait("btn('确认恢复') && $('.app').inert")
    check('恢复先展示备份数量和草稿处置，默认焦点在取消', await js(`$('.restore-dialog').textContent.includes('未提交的改动') &&
      document.activeElement === btn('取消',$('.restore-dialog'))`))
    await shot('restore-preview')
    await js("press(document.activeElement,'Escape')")
    await wait("!$('.app').inert && !$('.restore-dialog')")
    check('取消恢复不改变库和草稿', !!db.get("SELECT id FROM note WHERE title='只在归档之后创建'") &&
      await js("!!localStorage['kg.writeDraft:before']"))
    await js("new Promise(resolve=>requestAnimationFrame(()=>resolve(true)))")
    check('取消后焦点回到恢复按钮', await js("document.activeElement === btn('从备份恢复')"))
    await js("btn('从备份恢复').click()")
    await wait("btn('确认恢复')")
    await js("btn('确认恢复').click()")
    await wait("btn('进入资料库') && $('.restore-path')", 30000)
    const archive = await js("$('.restore-path').dataset.tip")
    check('长备份路径折叠保留后缀', await js("$('.restore-path').textContent.includes('…') && $('.restore-path').textContent.endsWith('.drafts.json')"))
    assert.ok(archive.startsWith(kgHome()+'/kg.db.bak-') && archive.endsWith('.drafts.json'))
    const archived = readFileSync(archive, 'utf8')
    check('旧库旁保留可读的手写改动副本，限定当前用户读取', archived.includes('草稿留在旧库旁') &&
      archived.includes('待提交的本机文章') && (statSync(archive).mode & 0o077) === 0)
    check('切换成功不会把旧改动混入恢复的资料库', !db.get("SELECT id FROM note WHERE title='只在归档之后创建'") &&
      await js("!sessionStorage['kg.edit.note.before'] && !localStorage['kg.writeDraft:before'] && $('.app').inert"))
    await shot('restore-done')
    check('未捕获的渲染异常为零', await js('!missed.length'))
    await js("unsubscribe()")
    const reload = new Promise<void>(resolve => win.webContents.once('did-finish-load', () => resolve()))
    await js("btn('进入资料库').click()")
    await reload
    await wait("!!document.querySelector('.sidebar') && !document.querySelector('.app').inert")
    check('恢复后重新加载可正常访问，原草稿未被启动迁移写回', !db.get('SELECT key FROM writing_draft') &&
      await js("window.kg.health().then(r=>r.ok)"))
  } finally { dialog.showOpenDialog = choose }
  win.webContents.debugger.detach()
  win.destroy()
  db.close()
  const reopened = openDb(dbPath())
  let reopenedNote = ''
  try {
    check('关闭并重新打开后笔记和回答仍在，已清草稿没有复活',
      !!reopened.get("SELECT * FROM note WHERE body LIKE '%仍应保留的摘录%'") &&
      !!reopened.get('SELECT id FROM qa_thread') && !reopened.get('SELECT key FROM writing_draft'))
    check('重新打开后外键检查为空', reopened.all('PRAGMA foreign_key_check').length===0)
    const note = listNotes(reopened).find(n => n.body === '切换页面仍应保留的摘录')
    assert.ok(note)
    reopenedNote = note.id
    assert.equal(updateNote(reopened, note.id, { body:'二次保存后保留的片段' }), true)
    assert.equal(updateNote(reopened, 'not-present', { title:'无效修改' }), false)
  } finally { reopened.close() }
  const second = openDb(dbPath())
  try {
    const saved = listNotes(second).filter(n => n.id === reopenedNote)
    check('重新打开再编辑后正文唯一且未产生无效关联',
      saved.length===1 && saved[0]!.body==='二次保存后保留的片段' && saved[0]!.sourceIds.length===0 &&
      !saved[0]!.threadId && !!second.get("SELECT id FROM note WHERE title='笔记甲' AND body='原文摘录'"))
    assert.deepEqual(second.all('PRAGMA foreign_key_check'), [])
  } finally { second.close() }
  console.log('验收合计', { passed, failed: failures.length })
  assert.deepEqual(failures, [])
  console.log('REOPEN_OK')
}
app.whenReady().then(verify).then(() => app.exit(0), err => { console.error(err); app.exit(1) })

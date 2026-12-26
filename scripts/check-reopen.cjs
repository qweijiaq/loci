// macOS main-process lifecycle, with isolated data and no global shortcuts.
const { app, BrowserWindow, globalShortcut } = require('electron')
const assert = require('node:assert/strict')
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const path = require('node:path')
const profile = app.commandLine.getSwitchValue('user-data-dir')
assert(profile && path.basename(path.dirname(profile)).startsWith('loci-reopen-'))
assert.equal(process.env.KG_HOME, path.join(path.dirname(profile), 'library'))
globalShortcut.register = () => false
require(process.env.TEST_LOCI_MAIN || '../dist/main/index.cjs')
async function ready() {
  for (let i = 0; i < 600; i++) {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('renderer/index.html'))
    if (win && !win.webContents.isLoading() && await win.webContents.executeJavaScript("!!window.kg && !!document.querySelector('#root > *')")) {
      assert((await win.webContents.executeJavaScript('kg.health()')).ok)
      return win
    }
    await delay(50)
  }
  throw Error('No usable main window')
}
async function test() {
  let win = await ready()
  const js = expr => win.webContents.executeJavaScript(expr)
  await js("kg.saveNote({title:'reopen probe',body:'preserve me'})")
  const reopen = async () => {
    const closed = new Promise(resolve => win.once('closed', resolve))
    win.close()
    await closed
    app.emit('activate', {}, false)
    win = await ready()
    assert(await js("kg.notes().then(rows => rows.some(item=>item.body==='preserve me'))"))
  }
  await reopen()
  console.log('NORMAL_REOPEN_OK')
  win.once('close', event => event.preventDefault())
  app.quit()
  await delay(750)
  await reopen()
  console.log('CANCELLED_QUIT_REOPEN_OK')
  const helper = new BrowserWindow({show:false})
  await reopen()
  helper.destroy()
  console.log("HELPER_REOPEN_OK")
  await js("kg.saveNote({title:'after reopen',body:'still writable'})")
  assert(await js("kg.notes().then(rows=>rows.some(item=>item.body==='still writable'))"))
  app.once('quit', () => console.log('REOPEN_OK'))
  app.quit()
}
app.whenReady().then(test).catch(err=>{console.error(err); app.exit(1)})

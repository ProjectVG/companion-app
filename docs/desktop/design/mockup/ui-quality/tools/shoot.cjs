// electron shoot.cjs --root=<out/renderer> --list=<scenarios.json> --out=<폴더> [--only=정규식]
const { app, BrowserWindow, session } = require('electron'); const fs = require('fs'); const path = require('path')
const arg = (n, d) => (process.argv.find((a) => a.startsWith(`--${n}=`)) || `--${n}=${d ?? ''}`).slice(n.length + 3)
app.commandLine.appendSwitch('force-device-scale-factor', '1'); app.setPath('userData', path.join(arg('out'), '..', 'udata')); app.disableHardwareAcceleration()
const root = arg('root'), out = arg('out'), only = new RegExp(arg('only', '.'))
const list = JSON.parse(fs.readFileSync(arg('list'), 'utf8')).filter((x) => only.test(x.name))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_, __, cb) => cb(false))
  let i = 0; const report = {}
  const work = async () => { for (;;) { const x = list[i++]; if (!x) return
    const [w, h] = x.size || [1100, 728]
    const win = new BrowserWindow({ show: false, width: w, height: h, webPreferences: { offscreen: true, preload: path.join(__dirname, 'mock.cjs'), contextIsolation: false, sandbox: false, additionalArguments: ['--scn=' + encodeURIComponent(JSON.stringify(x.state || {}))] } })
    win.webContents.setAudioMuted(true)
    const errs = []; win.webContents.on('console-message', (e) => { if (e.level === 'error') errs.push(e.message) })
    try {
      if (x.url) await win.loadURL(x.url); else await win.loadFile(x.file || path.join(root, x.page || 'app', 'index.html'), x.hash ? { hash: x.hash } : undefined)
      const d = win.webContents.debugger; d.attach('1.3'); const cdp = (m, p) => d.sendCommand(m, p)
      const z = x.zoom || 1
      await cdp('Emulation.setDeviceMetricsOverride', { width: Math.round(w / z), height: Math.round(h / z), deviceScaleFactor: z, mobile: false })
      await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: x.dark ? 'dark' : 'light' }, { name: 'prefers-reduced-motion', value: x.reduce ? 'reduce' : 'no-preference' }] })
      await cdp('Emulation.setFocusEmulationEnabled', { enabled: true })
      await sleep(500)
      const point = (sel) => win.webContents.executeJavaScript(`(()=>{const e=${sel};if(!e)return null;e.scrollIntoView({block:'nearest'});const b=e.getBoundingClientRect();return[b.x+b.width/2,b.y+b.height/2]})()`)
      const q = (t) => t.startsWith('text=') ? `[...document.querySelectorAll('button,[role=tab],summary,label,a')].filter(e=>e.offsetParent).find(e=>(e.getAttribute('aria-label')||e.textContent).trim()===${JSON.stringify(t.slice(5))})` : `[...document.querySelectorAll(${JSON.stringify(t)})].find(e=>e.offsetParent)`
      for (const a of x.do || []) {
        const [k, v, v2] = a
        if (k === 'click' || k === 'hover' || k === 'menu') { const p = await point(q(v)); if (!p) { errs.push('못 찾음: ' + v); continue }
          await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p[0], y: p[1] })
          if (k !== 'hover') for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: k === 'menu' ? 'right' : 'left', clickCount: 1 }) }
        if (k === 'type') await cdp('Input.insertText', { text: v })
        if (k === 'key') for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: v, code: v, windowsVirtualKeyCode: v2 || { Tab: 9, Enter: 13, Escape: 27 }[v], ...(v === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) })
        if (k === 'js') await win.webContents.executeJavaScript(v)
        await sleep(k === 'wait' ? v : 140)
      }
      if (!(x.do || []).some((a) => a[0] === 'hover')) await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 })
      await sleep(350)
      const m = await win.webContents.executeJavaScript(`({sw:document.documentElement.scrollWidth,iw:innerWidth,over:[...document.querySelectorAll('body *')].filter(e=>{const b=e.getBoundingClientRect();return b.width&&e.offsetParent&&b.right>innerWidth+1&&getComputedStyle(e).visibility!=='hidden'}).slice(0,4).map(e=>e.className||e.tagName)})`)
      if (x.full) { const fh = await win.webContents.executeJavaScript(x.full); await cdp('Emulation.setDeviceMetricsOverride', { width: Math.round(w / z), height: Math.max(Math.round(h / z), fh), deviceScaleFactor: z, mobile: false }); await sleep(250) }
      const shot = await cdp('Page.captureScreenshot', { format: 'png' })
      const f = path.join(out, x.name + '.png'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.from(shot.data, 'base64'))
      report[x.name] = { ...m, errs: errs.filter((e) => !/Content Security|microphone/i.test(e)).slice(0, 3) }
    } catch (e) { report[x.name] = { fatal: String(e) } }
    win.destroy() } }
  await Promise.all(Array.from({ length: 5 }, work))
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 1))
  for (const [n, r] of Object.entries(report)) if (r.fatal || r.errs?.length || r.sw > r.iw || r.over?.length) console.log(n, JSON.stringify(r))
  console.log(Object.keys(report).length, 'shots'); app.exit(0)
})
app.on('window-all-closed', () => {})

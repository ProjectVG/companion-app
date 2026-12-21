// 확인용 무대(별도 Electron 프로세스): 화면 녹화에 사용자의 실제 화면이 찍히지 않도록 단색 배경 창을 깔고,
// 그 위에 "시험 창" 하나를 둔다. 오버레이는 다른 프로세스의 창 위에만 앉으므로 이 창이 별도 프로세스여야 한다.
// 명령은 --cmd 파일에 한 줄에 JSON 하나씩 적는다(포커스를 빼앗지 않게 showInactive로 띄운다. 시험 창은 오버레이가 "앉을 수 있는 창"으로 읽어야 하므로 focusable이다. 배경 창만 focusable:false): {"move":{"x":..,"y":..}} {"glide":{"x":..,"y":..,"ms":..}} {"close":1} {"quit":1}
// stdout으로 준비되면 {"ready":{"back":{...},"win":{...}}}를 한 줄 낸다.
const { app, BrowserWindow, screen } = require('electron')
const fs = require('node:fs')

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const cmdFile = arg('cmd', '')
const area = JSON.parse(arg('area', '{"x":60,"y":40,"width":1280,"height":760}'))
const start = JSON.parse(arg('win', '{"x":420,"y":300,"width":560,"height":340}'))

const page = (body) => `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><title></title><body style="margin:0;${body}">`)}`

app.whenReady().then(() => {
  const back = new BrowserWindow({ ...area, frame: false, resizable: false, skipTaskbar: true, focusable: false, show: false, title: '',
    backgroundColor: '#dfe5e1', hasShadow: false })
  back.on('page-title-updated', (event) => event.preventDefault())
  void back.loadURL(page('background:linear-gradient(160deg,#dfe5e1,#cfd8d3);height:100vh'))
  back.once('ready-to-show', () => back.showInactive())

  let victim
  const openVictim = () => {
    victim = new BrowserWindow({ ...start, title: '시험 창', backgroundColor: '#fbfaf7', show: false, resizable: false,
      maximizable: false, minimizable: false, skipTaskbar: true })
    victim.on('page-title-updated', (event) => event.preventDefault())
    victim.setMenuBarVisibility(false)
    void victim.loadURL(page(`background:#fbfaf7;font:14px 'Malgun Gothic',sans-serif;color:#5b6461;padding:24px`)
      .replace('</title>', '</title>') )
    victim.webContents.on('did-finish-load', () => {
      void victim.webContents.executeJavaScript(`document.body.innerHTML='<div style="height:14px;width:40%;background:#d9d5cc;border-radius:7px;margin-bottom:14px"></div>'+
        '<div style="height:10px;width:88%;background:#e9e6df;border-radius:5px;margin-bottom:10px"></div>'.repeat(7)`)
    })
    victim.once('ready-to-show', () => {
      victim.showInactive()
      victim.moveTop()
      send({ ready: { back: back.getBounds(), win: victim.getBounds() } })
    })
  }
  openVictim()

  let glide
  const stop = () => glide && clearInterval(glide)
  // GUI 프로세스의 stdin은 믿을 수 없어 명령 파일(한 줄에 JSON 하나)을 짧은 주기로 읽는다.
  let offset = 0
  setInterval(() => {
    let size = 0
    try { size = fs.statSync(cmdFile).size } catch { return }
    if (size <= offset) return
    const fd = fs.openSync(cmdFile, 'r')
    const buffer = Buffer.alloc(size - offset)
    fs.readSync(fd, buffer, 0, buffer.length, offset)
    fs.closeSync(fd)
    offset = size
    for (const line of buffer.toString('utf8').split('\n')) if (line.trim()) handle(line)
  }, 15)
  const handle = (line) => {
    let cmd
    try { cmd = JSON.parse(line) } catch { return }
    if (cmd.move && victim && !victim.isDestroyed()) {
      stop()
      victim.setBounds({ ...victim.getBounds(), x: cmd.move.x, y: cmd.move.y })
      send({ bounds: victim.getBounds() })
    } else if (cmd.glide && victim && !victim.isDestroyed()) {
      stop()
      const from = victim.getBounds()
      const t0 = Date.now()
      glide = setInterval(() => {
        const t = Math.min(1, (Date.now() - t0) / cmd.glide.ms)
        const u = t * t * (3 - 2 * t)
        victim.setBounds({ ...from, x: Math.round(from.x + (cmd.glide.x - from.x) * u), y: Math.round(from.y + (cmd.glide.y - from.y) * u) })
        if (t >= 1) {
          stop()
          send({ glided: victim.getBounds() })
        }
      }, 8)
    } else if (cmd.close && victim && !victim.isDestroyed()) {
      stop()
      victim.destroy()
      send({ closed: true })
    } else if (cmd.reopen) {
      openVictim()
    } else if (cmd.quit) {
      app.quit()
    }
  }
})

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}
app.on('window-all-closed', () => {})

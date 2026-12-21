// 같이 있기(오버레이) O1~O9 확인을 한 번의 실행에 담은 E2E. 앱을 한 번만 띄우고 캡처·합성 클립·측정치를 한꺼번에 남긴다.
//   npm run build
//   node e2e/overlay.e2e.mjs --pack <시험 모델 팩 폴더> --out <결과 폴더> [--ffmpeg <경로>] [--seconds 20]
// 결과: <out>/e2e-result.json(항목별 통과/실패와 측정치), 캡처 PNG, 클립 mp4(합성 프레임), 장면 시트 PNG.
// 시험 규칙(scripts/overlay-q/harness.mjs 머리말): 실제 마우스·OS 드래그·주 화면을 쓰지 않는다. 첫 단계에서 모든 창이 보조 모니터 안에 있는지 검사한다.
// 계산으로 확인되는 것(배치·대기 동작·표정 진폭)은 tests/unit/overlay*.test.ts가 맡는다. 이 파일은 앱을 띄워야만 보이는 것만 다룬다.
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { cpus } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import electron from 'electron'
import { launch, quietArea, root, sleep, stray } from '../scripts/overlay-q/harness.mjs'

const { values } = parseArgs({ options: { pack: { type: 'string' }, out: { type: 'string' }, ffmpeg: { type: 'string' }, seconds: { type: 'string' },
  'no-model': { type: 'boolean' }, display: { type: 'string' } } })
// --no-model: Live2D 모델·Cubism Core 없이 도는 부분만(창 위치, 앉기·따라가기·떨어지기, 구석, CPU). 시선·표정·말풍선·프레임·퇴장 확인은 건너뛴다.
// CI는 --no-model --display hidden으로 저장소의 시험 팩(tests/fixtures/scene-pack)을 쓴다.
const NOMODEL = Boolean(values['no-model'])
// 구석 시험의 변: 보조 모니터는 오른쪽 변이 비어 있다. hidden은 주 화면 좌표를 빌리는데, 그 오른쪽에 모니터가 붙어 있는 PC가 있어 왼쪽 변을 쓴다(단일 모니터 CI는 어느 쪽이든 비어 있다).
const SIDE = values.display === 'hidden' ? 'left' : 'right'
const DISPLAY = values.display ?? 'secondary'
if (DISPLAY !== 'secondary' && DISPLAY !== 'hidden') throw new Error('--display는 secondary 또는 hidden')
if (!values.pack && !NOMODEL) throw new Error('--pack 필요')
const PACK = values.pack ?? 'tests/fixtures/scene-pack'
const out = resolve(values.out ?? 'q-e2e')
mkdirSync(out, { recursive: true })
const SECONDS = Number(values.seconds ?? (NOMODEL ? 6 : 12))
const WORK = quietArea(DISPLAY)
// 캡처·합성 영역: 보조 모니터의 아래 740px(소유자의 창이 위쪽에 열려 있을 수 있어 화면 녹화는 하지 않는다).
const AREA = { x: WORK.x, y: WORK.y + WORK.height - 740, width: Math.min(1080, WORK.width), height: 740 }
const HOME = { x: AREA.x + 330, y: AREA.y + 119 }
const result = { noModel: NOMODEL, display: DISPLAY, skipped: NOMODEL ? ['O1 시선', 'O8 표정', '말하기 버튼', 'O7 말풍선', 'O5 퇴장·등장', 'O9 프레임'] : [], area: AREA, work: WORK, cores: cpus().length, checks: [], measures: {} }
process.on('unhandledRejection', (reason) => { result.checks.push({ name: '처리되지 않은 오류', ok: false, detail: String(reason?.stack ?? reason) }); console.log('FAIL 처리되지 않은 오류', String(reason?.stack ?? reason)) })
const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); console.log(ok ? 'PASS' : 'FAIL', name, detail === undefined ? '' : JSON.stringify(detail)) }

const h = await launch({ pack: PACK, out, display: DISPLAY, noModel: NOMODEL, settings: { overlayPosition: HOME, overlayScale: 1 } })
let stage = null
const finish = async (code) => {
  result.logs = h.logs.filter((line) => !/ log |\[CSM\]|info /.test(line)).slice(0, 30)
  writeFileSync(join(out, 'e2e-result.json'), JSON.stringify(result, null, 2))
  await h.close()
  if (stage) { stage.kill() }
  process.exit(code)
}

// ── 0-1. 오버레이가 내려져 있지 않은가(전체 화면·잠금·방해 금지면 커서·말풍선이 모두 멈춰 항목이 줄줄이 실패한다) ──
const suppressed = await h.overlay.evaluate(async () => (await window.companion.state.snapshot()).data.state.overlay.suppressed)
check('오버레이가 내려져 있지 않다(suppressed=false)', suppressed === false, { suppressed })
if (suppressed !== false) await finish(1)

// ── 0-2. 소리가 꺼져 있는가(가짜 음성이 스피커로 나오면 사용자가 괴롭다) ──
const muted = await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).map((w) => w.webContents.isAudioMuted()))
check('소리: 모든 창이 음소거', muted.length > 0 && muted.every(Boolean), muted)
if (!muted.every(Boolean)) await finish(1)

// ── 0. 화면 검사: 보조 모니터 밖에 창이 하나라도 있으면 바로 끝낸다 ──
const strays = await stray(h.app, DISPLAY)
check('화면: 모든 창이 보조 모니터 안(hidden이면 해당 없음)', strays.length === 0, strays)
if (strays.length) await finish(1)

const overlayPage = () => h.app.windows().find((page) => !page.isClosed() && page.url().includes('/overlay/index.html'))
const probe = (fn, ...args) => overlayPage().evaluate(fn, ...args)
// 포인터는 덮지 않는다(시선은 메인이 보내는 가짜 커서를 따른다).
const hold = (mood) => probe((mood) => window.__overlayProbe.override({ mood, hour: 14, activity: 'day_off' }), mood)
const params = () => probe(() => window.__overlayProbe.params())
// 창이 잠깐 안 보이는 순간(다시 읽기)을 견디고, 끝내 없으면 창 목록을 남겨 원인을 찾게 한다.
const bounds = async () => {
  for (let i = 0; i < 30; i += 1) {
    const info = await h.info()
    if (info) return info.bounds
    await sleep(200)
  }
  const list = await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({ destroyed: w.isDestroyed(), url: w.isDestroyed() ? '' : w.webContents.getURL().slice(-40) })))
  result.windowsWhenLost = list
  throw new Error(`overlay window not found: ${JSON.stringify(list)}`)
}
const place = (b) => h.app.evaluate(({ BrowserWindow }, b) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/overlay/'))?.setBounds(b), b)
// hidden 창은 Playwright 화면 캡처가 끝나지 않을 수 있어(CI에서 30초 시간 초과) 메인의 capturePage()로 찍는다. 빈 그림이면 기록만 남긴다.
async function capture() {
  if (DISPLAY !== 'hidden') return overlayPage().screenshot({ omitBackground: true })
  const data = await h.app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('/overlay/'))
    if (!win) return null
    const image = await Promise.race([win.webContents.capturePage(), new Promise((done) => setTimeout(() => done(null), 5000))])
    return image && !image.isEmpty() ? image.toPNG().toString('base64') : null
  })
  return data ? Buffer.from(data, 'base64') : null
}
const shot = async (name) => {
  const png = await capture()
  if (png) writeFileSync(join(out, `${name}.png`), png)
  else (result.captureSkipped ??= []).push(name)
}
const overlayState = () => probe(async () => { const { dock, peek, perch } = (await window.companion.state.snapshot()).data.state.overlay; return { dock, peek, perch } })
// 퇴장 뒤 오버레이 창이 새로 만들어지므로 h.overlay가 아니라 지금 열린 페이지로 끈다(실제 마우스는 쓰지 않는다).
async function drag(from, to, steps = 24) {
  await h.cursor(from.x, from.y)
  await probe(() => window.companion.overlay.drag('start'))
  for (let i = 1; i <= steps; i += 1) {
    await h.cursor(from.x + (to.x - from.x) * (i / steps), from.y + (to.y - from.y) * (i / steps))
    await probe(() => window.companion.overlay.drag('move'))
    await sleep(16)
  }
  await probe(() => window.companion.overlay.drag('end'))
}
const away = { x: AREA.x + 40, y: AREA.y + 40 }

// ── 합성용 표본 추출기: 화면을 녹화하지 않고 오버레이를 투명 PNG로 캡처 + 창 위치·커서·라벨을 남긴다 ──
let cursorNow = null
let labelNow = ''
function sampler(name, victim = () => null) {
  const dir = join(out, name)
  mkdirSync(dir, { recursive: true })
  const samples = []
  let running = true
  const loop = (async () => {
    for (let i = 0; running; i += 1) {
      let b = null
      let png = null
      try { [b, png] = await Promise.all([h.info().then((info) => info?.bounds ?? null), capture()]) } catch { b = null }
      const at = Date.now()
      if (b && png) writeFileSync(join(dir, `o${i}.png`), png)
      samples.push({ i, at, overlay: b && png ? b : null, victim: victim(at), cursor: cursorNow, label: labelNow })
      await sleep(25)
    }
  })()
  return async () => {
    running = false
    await loop
    writeFileSync(join(dir, 'frames.json'), JSON.stringify({ area: AREA, work: WORK, samples }))
    return samples.length
  }
}

try {
  await sleep(2500)
  {
    // 창 위치: 저장해 둔 자리에 뜬다(모델 없이도 성립한다).
    const b = await bounds()
    check('창 위치: 저장한 자리에 오버레이 창이 뜬다', Math.abs(b.x - HOME.x) <= 3 && Math.abs(b.y - HOME.y) <= 3, { bounds: b, home: HOME })
  }
  await hold('neutral')
  await h.cursor(away.x, away.y)
  await sleep(1200)

  // ── O1 시선: 커서를 머리 둘레로 옮겨 값과 클립을 남긴다 ──
  if (!NOMODEL) {
    const b = await bounds()
    const head = { x: b.x + b.width / 2, y: b.y + 190 }
    const stop = sampler('gaze')
    const t0 = Date.now()
    const path = (t) => {
      if (t < 1.4) return [380, 0]
      if (t < 2.8) return [-380, 0]
      if (t < 4.2) return [0, -330]
      if (t < 5.6) return [0, 280]
      const a = ((t - 5.6) / 4) * Math.PI * 2
      return [Math.cos(a) * 340, Math.sin(a) * 260]
    }
    const seen = {}
    while ((Date.now() - t0) / 1000 < 9.6) {
      const t = (Date.now() - t0) / 1000
      const [dx, dy] = path(t)
      cursorNow = { x: head.x + dx, y: head.y + dy }
      await h.cursor(cursorNow.x, cursorNow.y)
      await sleep(40)
      if (t > 1.0 && t < 1.4) seen.right = await params()
      if (t > 2.4 && t < 2.8) seen.left = await params()
    }
    result.gazeFrames = await stop()
    cursorNow = null
    check('O1 시선: 오른쪽 커서에 오른쪽, 왼쪽 커서에 왼쪽을 본다', seen.right && seen.left && seen.right.gaze_x * seen.left.gaze_x < 0 && Math.abs(seen.right.gaze_x) > 0.5 && Math.abs(seen.left.gaze_x) > 0.5,
      { right: seen.right?.gaze_x, left: seen.left?.gaze_x })
    await h.cursor(away.x, away.y)
  }

  // ── O8 표정 + 감정 효과 층: 네 표정을 이어서 보이고 효과가 실제로 그려지는지 센다 ──
  if (!NOMODEL) {
    const stop = sampler('expressions')
    const fxSeen = {}
    const countFx = () => probe(() => document.querySelectorAll('.fx > *').length)
    for (const [label, mood, seconds] of [['평소', 'neutral', 1.6], ['기쁨', 'joy', 3.2], ['미안함', 'dismay', 3.2], ['졸림', 'sleepy', 3.4]]) {
      labelNow = label
      await hold(mood)
      const until = Date.now() + seconds * 1000
      let top = 0
      while (Date.now() < until) { top = Math.max(top, await countFx()); await sleep(150) }
      fxSeen[label] = top
    }
    labelNow = '놀람'
    await hold('neutral')
    await sleep(800)
    await probe(() => window.__overlayProbe.react('startle'))
    let top = 0
    for (let i = 0; i < 10; i += 1) { top = Math.max(top, await countFx()); await sleep(180) }
    fxSeen['놀람'] = top
    labelNow = ''
    result.expressionFrames = await stop()
    check('O8 표정: 기쁨·미안함·졸림·놀람에 감정 효과가 그려지고 평소에는 없다', fxSeen['기쁨'] > 0 && fxSeen['미안함'] > 0 && fxSeen['졸림'] > 0 && fxSeen['놀람'] > 0 && fxSeen['평소'] === 0, fxSeen)
  }

  // ── 말하기 버튼: 평소 숨김, 커서가 가까우면 보임 ──
  if (!NOMODEL) {
    await h.cursor(away.x, away.y)
    await sleep(1800)
    const b = await bounds()
    const opacity = () => probe(() => { const el = document.querySelector('.talk'); return el ? +getComputedStyle(el).opacity : null })
    const hidden = await opacity()
    await shot('talk-away')
    await h.cursor(b.x + b.width / 2 + 20, b.y + b.height * 0.8)
    await sleep(900)
    const shown = await opacity()
    await shot('talk-near')
    await h.cursor(away.x, away.y)
    await sleep(1800)
    const again = await opacity()
    check('말하기 버튼: 멀면 숨고 가까우면 보인다', hidden === 0 && shown === 1 && again === 0, { hidden, shown, again })
  }

  // ── O7 말풍선: 창을 가장자리에 걸쳐도 작업 영역 안에 머문다 ──
  if (!NOMODEL) {
    const size = { width: (await bounds()).width, height: (await bounds()).height }
    await hold('joy')
    const cases = [
      ['inside', { x: AREA.x + 300, y: AREA.y + 100 }],
      // 왼쪽 변은 주 화면과 붙어 있어 창을 걸치지 않는다(주 화면에 창이 보이면 안 된다). 오른쪽 변은 어느 화면과도 붙지 않아 걸쳐도 된다.
      ['left-flush', { x: WORK.x }], ['right-edge', { x: WORK.x + WORK.width - 230 }], ['top-edge', { y: WORK.y }],
      ['top-left', { x: WORK.x, y: WORK.y }], ['peek-right', { x: WORK.x + WORK.width - 276 }],
      ['bottom-edge', { y: WORK.y + WORK.height - 470 }],
    ]
    const cut = []
    const trouble = []
    const SAY = '어, 왔네. 오늘 가게 쉬는 날이라 밖에 나와 있어. 너는 뭐 해? 점심은 먹었어? 나는 방금 먹었는데 아직 배가 불러.'
    const LONG = `${SAY} ${SAY.slice(0, 45)}` // 한 쪽(90자)을 넘고 한 번에 보낼 수 있는(120자) 길이: 한 문장짜리 긴 글
    const bubbleInfo = () => probe(() => {
      const el = document.querySelector('.bubble')
      const p = el?.querySelector('p')
      const flow = p?.querySelector('.flow')
      if (!el || !p || !flow) return null
      const box = el.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(flow)
      const rects = [...range.getClientRects()]
      const last = rects[rects.length - 1]
      const pr = p.getBoundingClientRect()
      return { left: box.left + window.screenX, right: box.right + window.screenX, top: box.top + window.screenY, bottom: box.bottom + window.screenY,
        l: window.screen.availLeft, t: window.screen.availTop, r: window.screen.availLeft + window.screen.availWidth, b: window.screen.availTop + window.screen.availHeight,
        text: flow.textContent, rest: flow.querySelector('.rest')?.textContent ?? '', clipped: el.hasAttribute('data-clipped'),
        pHeight: p.clientHeight, flowHeight: flow.offsetHeight, lineHeight: parseFloat(getComputedStyle(p).lineHeight) || 27,
        lastVisible: !!last && last.bottom <= pr.bottom + 1.5,
        // 원인 추적용: 보이는 높이(--vh)·최대 높이(--maxh)·자리·폭·스크롤
        debug: { restLength: flow.querySelector('.rest')?.textContent.length ?? 0, vh: p.style.getPropertyValue('--vh'), maxh: p.style.getPropertyValue('--maxh'), side: el.dataset.side ?? 'above', boxWidth: Math.round(box.width), scrollTop: p.scrollTop, flowWidth: flow.offsetWidth } }
    })
    const settle = async () => { for (let i = 0; i < 160; i += 1) { const r = await bubbleInfo(); if (r && r.rest === '') return r; await sleep(250) } return bubbleInfo() }
    // 긴 글은 글이 다 나오기까지(가짜 음성 길이) 오래 걸린다. 다 나온 뒤에 잰다.
    for (const [name, at, text] of [['short', { x: AREA.x + 300, y: AREA.y + 100 }, '응, 왔어.'], ['inside', { x: AREA.x + 300, y: AREA.y + 100 }, SAY],
      ...cases.slice(1).map(([n, a]) => [n, a, SAY]),
      // 아주 긴 글은 말이 끝나기까지 오래 걸려 뒤 말풍선을 막으므로 맨 마지막에 둔다.
      ['long', { x: AREA.x + 300, y: AREA.y + 100 }, LONG]]) {
      await place({ ...size, x: AREA.x + 300, y: AREA.y + 100, ...at })
      // 앞 말풍선을 닫아 둔다(말은 차례로 이어져서 닫지 않으면 앞 글이 남는다).
      await probe(() => document.querySelector('.bubble button[aria-label]')?.click())
      await sleep(500)
      await probe((text) => window.__overlayProbe.say(text), text)
      await sleep(400)
      const r = await settle()
      await sleep(500)
      if (!r || r.left < r.l || r.right > r.r || r.top < r.t || r.bottom > r.b) cut.push({ name, r })
      // 말은 절대 자르지 않는다: 글 전체가 DOM에 있고 마지막 줄이 보이며, 높이는 글에 맞다(넘치면 위가 밀려 올라간다).
      if (r) {
        if (r.text !== text) trouble.push({ name, why: '글이 바뀜/잘림', text: r.text })
        if (!r.lastVisible) trouble.push({ name, why: '마지막 줄이 안 보임' })
        // 넘치면(보이는 높이 < 글 높이) 반드시 앞부분이 밀려 올라가 있어야 한다.
        if (r.pHeight < r.flowHeight - 3 && !r.clipped) trouble.push({ name, why: '글이 넘치는데 밀려 올라가지 않음', pHeight: r.pHeight, flowHeight: r.flowHeight, debug: r.debug })
        if (!r.clipped && Math.abs(r.pHeight - r.flowHeight) > 3) trouble.push({ name, why: '높이가 글보다 큼/작음', pHeight: r.pHeight, flowHeight: r.flowHeight })
        if (name === 'short' && r.pHeight > r.lineHeight * 1.3) trouble.push({ name, why: '한 줄 글인데 말풍선이 큼', pHeight: r.pHeight })
      }
      await shot(`bubble-${name}`)
    }
    check('O7 말풍선: 작업 영역 안에 머문다', cut.length === 0, cut)
    check('O7 말풍선: 글을 자르지 않고 높이가 글에 맞다', trouble.length === 0, trouble)
    await place({ ...size, ...HOME })
    await sleep(600)
  }

  // ── O3 창 위에 앉기: 별도 프로세스의 시험 창 위에 놓고 → 끌어 보고 → 닫아 본다(배율 0.6) ──
  // 시험 창은 실제로 화면에 뜨므로, 보조 모니터가 없는 hidden 모드는 CI(가상 화면)에서만 돈다. 소유자의 주 화면에는 띄우지 않는다.
  if (DISPLAY !== 'hidden' || process.env.CI) {
    await probe(() => window.companion.overlay.setScale(0.6))
    await sleep(800)
    const cmdFile = join(out, 'stage-cmd.jsonl')
    writeFileSync(cmdFile, '')
    stage = spawn(electron, [join(root, 'scripts', 'overlay-q', 'stage-main.cjs'), `--area=${JSON.stringify(AREA)}`, `--win=${JSON.stringify({ x: AREA.x + 300, y: AREA.y + 380, width: 560, height: 340 })}`, `--cmd=${cmdFile}`],
      { stdio: ['ignore', 'pipe', 'inherit'], env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'ELECTRON_RUN_AS_NODE')) })
    const events = []
    const waiters = []
    createInterface({ input: stage.stdout }).on('line', (line) => {
      let message
      try { message = JSON.parse(line) } catch { return }
      events.push(message)
      for (const waiter of waiters.splice(0)) waiter(message)
    })
    const next = (key) => new Promise((done) => {
      const hit = events.find((event) => key in event)
      if (hit) { events.splice(events.indexOf(hit), 1); return done(hit[key]) }
      const wait = (message) => (key in message ? (events.splice(events.indexOf(message), 1), done(message[key])) : waiters.push(wait))
      waiters.push(wait)
    })
    const command = (message) => appendFileSync(cmdFile, `${JSON.stringify(message)}\n`)
    const ready = await next('ready')
    const outside = [ready.back, ready.win].filter((b) => b.x < WORK.x || b.x >= WORK.x + WORK.width)
    check('화면: 시험 창·배경 창도 보조 모니터 안', outside.length === 0, outside)
    if (outside.length) await finish(1)

    const track = { win: { ...ready.win }, glide: null, open: true }
    const victimAt = (now) => {
      if (!track.open) return null
      const g = track.glide
      if (!g) return { ...track.win }
      const u = Math.min(1, (now - g.start) / g.ms)
      const e = u * u * (3 - 2 * u)
      return { ...track.win, x: Math.round(g.from.x + (g.to.x - g.from.x) * e), y: Math.round(g.from.y + (g.to.y - g.from.y) * e) }
    }
    await place({ ...(await bounds()), x: AREA.x + 700, y: AREA.y + 20 })
    await h.cursor(away.x, away.y)
    await sleep(1200)
    const stop = sampler('perch', victimAt)
    await sleep(500)
    const win = ready.win
    const before = await bounds()
    const pad = Math.round(before.height * 0.03)
    const grab = { x: before.x + before.width / 2, y: before.y + before.height * 0.6 }
    const wantX = win.x + win.width * 0.55 - before.width / 2
    const wantY = win.y - before.height + pad - 14
    await drag(grab, { x: Math.round(wantX + (grab.x - before.x)), y: Math.round(wantY + (grab.y - before.y)) })
    await sleep(600)
    const perched = await bounds()
    const feet1 = perched.y + perched.height - pad - win.y
    const state1 = (await overlayState()).perch
    check('O3 앉기: 발끝이 창 윗변에 닿고 앉은 상태가 된다', Math.abs(feet1) <= 1 && state1 === 'window', { feetMinusTop: feet1, state: state1 })
    // 창을 끈다(setPosition과 같은 이동): 따라오는지
    command({ glide: { x: win.x - 260, y: win.y + 20, ms: 1400 } })
    track.glide = { from: { x: win.x, y: win.y }, to: { x: win.x - 260, y: win.y + 20 }, ms: 1400, start: Date.now() }
    const t0 = Date.now()
    while (Date.now() - t0 < 1500) await sleep(60)
    const moved = await next('glided')
    await sleep(400)
    const after = await bounds()
    const feet2 = after.y + after.height - pad - moved.y
    const dx = (after.x - perched.x) - (moved.x - win.x)
    check('O3 따라가기: 창을 끌면 같이 움직이고 발이 윗변에 붙어 있다', Math.abs(dx) <= 3 && Math.abs(feet2) <= 3, { dx, feetMinusTop: feet2 })
    await sleep(600)
    command({ close: 1 })
    await next('closed')
    track.open = false
    await sleep(1800)
    const landed = await bounds()
    const ground = (await h.info()).workArea
    const state3 = (await overlayState()).perch
    check('O3 닫으면 떨어진다: 앉은 상태가 풀리고 바닥으로 내려온다', state3 !== 'window' && landed.y + landed.height - pad >= ground.y + ground.height - 40, { state: state3, feet: landed.y + landed.height - pad, ground: ground.y + ground.height })
    result.perchFrames = await stop()
    result.perch = { window: win, perched, feet1, after, feet2, dx }
    command({ quit: 1 })
    await sleep(800)
    stage.kill()
    stage = null
    await probe(() => window.companion.overlay.setScale(1))
    await sleep(800)
    await place({ ...(await bounds()), ...HOME })
    await sleep(800)
  }

  // ── O5 등장·퇴장 ──
  if (!NOMODEL) {
    await hold('neutral')
    await h.cursor(away.x, away.y)
    const stop = sampler('enter-exit')
    labelNow = '서 있기'
    await sleep(1200)
    labelNow = '퇴장: 손을 흔들고 내려간다'
    await probe(() => window.companion.overlay.toggle())
    await sleep(3200)
    // 퇴장하면 오버레이 창이 닫힌다(info가 비어 있다).
    const hiddenNow = !(await h.info())?.visible
    labelNow = '등장: 아래에서 올라온다'
    await h.main.evaluate(() => window.companion.overlay.toggle())
    await sleep(5000)
    const shownNow = !!(await h.info())?.visible
    labelNow = ''
    await overlayPage()?.waitForFunction(() => window.__overlayProbe && window.__companionStage, null, { timeout: 60_000 })
    result.enterExitFrames = await stop()
    check('O5 퇴장 뒤 숨고 다시 부르면 나타난다', hiddenNow === true && shownNow === true, { hiddenNow, shownNow })
  }

  // ── O9 CPU·프레임: 상황별 25초가 아니라 --seconds(기본 20)초 평균 ──
  {
    const pids = await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('/overlay/'))?.webContents.getOSProcessId())
    const metrics = () => h.app.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, cpu: m.cpu.percentCPUUsage })))
    if (!NOMODEL) await probe(() => { window.__ticks = 0; window.__companionStage.app.ticker.add(() => { window.__ticks += 1 }) })
    let lastTicks = 0
    let lastAt = Date.now()
    const fps = async () => {
      if (NOMODEL) return 0
      const ticks = await probe(() => window.__ticks)
      const now = Date.now()
      const rate = ((ticks - lastTicks) * 1000) / (now - lastAt)
      lastTicks = ticks
      lastAt = now
      return rate
    }
    async function measure(name, drive) {
      await metrics(); await fps()
      const started = Date.now()
      const rows = []
      const rates = []
      let nextAt = started + 1000
      while (Date.now() - started < SECONDS * 1000) {
        await drive?.((Date.now() - started) / 1000)
        await sleep(100)
        if (Date.now() >= nextAt) { nextAt += 1000; rows.push(await metrics()); rates.push(await fps()) }
      }
      const avg = (pick) => rows.reduce((sum, row) => sum + row.filter(pick).reduce((inner, m) => inner + m.cpu, 0), 0) / rows.length
      const overlay = avg((m) => m.pid === pids)
      const gpu = avg((m) => m.type === 'GPU')
      const main = avg((m) => m.type === 'Browser')
      const total = overlay + gpu + main
      result.measures[name] = { seconds: SECONDS, fps: +(rates.reduce((s, v) => s + v, 0) / rates.length).toFixed(1), overlayRendererPct: +overlay.toFixed(2), gpuPct: +gpu.toFixed(2),
        mainPct: +main.toFixed(2), oneCorePct: +total.toFixed(2), wholePcPct: +(total / result.cores).toFixed(2) }
      console.log(name, JSON.stringify(result.measures[name]))
    }
    await place({ ...(await bounds()), ...HOME })
    await hold('neutral')
    const b = await bounds()
    const head = { x: b.x + b.width / 2, y: b.y + 190 }
    // 앞 시험의 말풍선이 남아 있으면 움직임으로 센다.
    await probe(() => document.querySelector('.bubble button[aria-label]')?.click())
    await h.cursor(away.x, away.y)
    await sleep(8000)
    await measure('still', null)
    if (!NOMODEL) await measure('activeGaze', (t) => h.cursor(head.x + Math.cos(t * 1.6) * 320, head.y + Math.sin(t * 1.6) * 240))
    await h.cursor(away.x, away.y)
    if (!NOMODEL) await measure('speaking', (t) => probe((t) => window.__companionStage?.setMouth?.(Math.abs(Math.sin(t * 9)) * 0.7), t))
    await probe(() => window.__companionStage?.setMouth?.(null))
    // ── O4 구석 숨기기: 바깥 가장자리로 끌어 넣고 커서가 다가오면 내밀고 멀어지면 숨는다. 숨은 채로 프레임 수도 잰다(12fps) ──
    await place({ ...(await bounds()), ...HOME })
    await sleep(600)
    const area = (await h.info()).workArea
    const b0 = await bounds()
    await drag({ x: b0.x + b0.width / 2, y: b0.y + b0.height * 0.6 }, { x: SIDE === 'left' ? area.x : area.x + area.width - 1, y: area.y + area.height - 200 })
    await h.cursor(area.x + area.width / 2, area.y + 300)
    await sleep(3500)
    const hiddenState = await overlayState()
    await shot('dock-hidden')
    const bd = await bounds()
    await h.cursor(SIDE === 'left' ? area.x + 40 : area.x + area.width - 40, bd.y + bd.height * 0.5)
    await sleep(1000)
    const peekState = await overlayState()
    await shot('dock-peek')
    await h.cursor(area.x + area.width / 2, area.y + 300)
    await sleep(2600)
    const awayState = await overlayState()
    check('O4 구석: 숨고, 커서가 오면 내밀고, 멀어지면 다시 숨는다', hiddenState.dock === SIDE && !hiddenState.peek && peekState.peek && !awayState.peek, { hiddenState, peekState, awayState })
      await measure('dockedHidden', null)
    const m = result.measures
    // 모델이 없는 CI 러너는 코어 수·부하가 들쭉날쭉해 값만 남기고, 넉넉한 한도(한 코어의 25%)로만 거른다.
    check(`O9 CPU: 모든 상황에서 한 코어의 ${NOMODEL ? 25 : 5}% 이하`, Object.values(m).every((x) => x.oneCorePct <= (NOMODEL ? 25 : 5)), Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.oneCorePct])))
    if (!NOMODEL) check('O9 프레임: 가만히 있으면 약 30fps, 움직이면 약 60fps, 숨으면 약 12fps', m.still.fps <= 36 && m.activeGaze.fps >= 55 && m.dockedHidden.fps <= 16, Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.fps])))
  }
  // O6 선명도: 배율 150%는 이 PC의 실제 배율을 바꾸지 않고는 같은 실행에서 만들 수 없어 --force-device-scale-factor 시험은 별도(scripts/overlay-q/shots.mjs --scale 1.5)로 둔다.
  const errors = h.logs.filter((line) => /pageerror| error /.test(line))
  check('렌더러 오류 없음', errors.length === 0, errors.slice(0, 5))
} catch (error) {
  check('E2E가 끝까지 실행됨', false, String(error?.stack ?? error))
}

// ── 클립·시트 합성(앱은 이미 닫는 중이어도 된다) ──
await h.close()
if (stage) stage.kill()
const py = process.platform === 'win32' ? 'python' : 'python3'
for (const name of NOMODEL ? [] : ['gaze', 'expressions', 'enter-exit', 'perch']) {
  const r = spawnSync(py, [join(root, 'scripts', 'overlay-q', 'compose.py'), join(out, name), ...(values.ffmpeg ? ['--ffmpeg', values.ffmpeg] : [])], { encoding: 'utf8' })
  console.log(name, r.status === 0 ? 'clip ok' : `clip failed ${r.stderr?.slice(-200)}`)
}
if (!NOMODEL) spawnSync(py, [join(root, 'scripts', 'overlay-q', 'sheets.py'), out], { encoding: 'utf8', stdio: 'inherit' })
result.logs = h.logs.filter((line) => !/ log |\[CSM\]|info /.test(line)).slice(0, 30)
writeFileSync(join(out, 'e2e-result.json'), JSON.stringify(result, null, 2))
const failed = result.checks.filter((c) => !c.ok)
console.log(`\n${result.checks.length - failed.length}/${result.checks.length} 통과`)
process.exit(failed.length ? 1 : 0)

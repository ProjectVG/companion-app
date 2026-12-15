// R4 실측: 빌드한 앱을 띄워 통화를 끝까지 돌린다. 가짜 TTS·STT와 echo 응답기라 모델 호출이 없다.
//   npm run build && node scripts/r4/probe.mjs --mic <말소리.wav> --out <결과 폴더> [--pack <팩 폴더>]
// 방문 확인에는 장면이 있는 팩과 가게가 열려 있는 시각이 필요하다. --tz AAA-14처럼 엔진의 시간대를 옮길 수 있다.
// --mic의 파일을 마이크 대신 되풀이해 넣는다(Chromium의 가짜 장치). 진짜 마이크는 열지 않는다.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { _electron } from 'playwright-core'
import electron from 'electron'

const { values } = parseArgs({ options: { mic: { type: 'string' }, out: { type: 'string' }, pack: { type: 'string' }, tz: { type: 'string' } } })
const out = resolve(values.out ?? 'r4-out')
const data = join(out, 'data')
rmSync(data, { recursive: true, force: true })
mkdirSync(data, { recursive: true })
writeFileSync(join(data, 'app-settings.json'), JSON.stringify({ onboarded: true, voiceEnabled: true, callHeadphones: true }))
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const result = { console: [] }
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

const app = await _electron.launch({
  executablePath: electron,
  args: [root, '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${resolve(values.mic ?? '')}`],
  cwd: root,
  env: { ...process.env, COMPANION_USER_DATA: data, COMPANION_RESPONDER: 'echo', COMPANION_VOICE_ENGINE: 'fake',
    COMPANION_PACK_DIR: values.pack ? resolve(values.pack) : '', COMPANION_OPEN_WINDOWS: 'ringing',
    ...(values.tz ? { TZ: values.tz } : {}) },
})
const watch = (page, name) => {
  page.on('console', (message) => result.console.push(`${name} ${message.type()} ${message.text()}`))
  page.on('pageerror', (error) => result.console.push(`${name} pageerror ${error.message}`))
}
app.on('window', (page) => watch(page, page.url().split('/').at(-2)))

async function windowOf(name) {
  for (let i = 0; i < 200; i += 1) {
    const page = app.windows().find((candidate) => !candidate.isClosed() && candidate.url().includes(`/${name}/index.html`))
    if (page) return page
    await sleep(100)
  }
  throw new Error(`no window ${name}`)
}
const stateOf = (page) => page.evaluate(async () => (await window.companion.state.snapshot()).data.state)
const events = (page) => page.evaluate(async () => (await window.companion.conv.page(200)).data.events)

async function call(main, video, seconds, name, inCall) {
  await main.getByRole('button', { name: video ? '영상 통화' : '음성 통화' }).click()
  const confirm = main.getByRole('button', { name: '걸기' })
  if (await confirm.isVisible().catch(() => false)) await confirm.click()
  const page = await windowOf('call')
  await page.locator('.call h1').waitFor()
  await page.evaluate(() => {
    const line = document.querySelector('.subtitle')
    window.__said = []
    new MutationObserver(() => window.__said.push(line.textContent)).observe(line, { childList: true, characterData: true, subtree: true })
  })
  const seen = { subtitles: [], status: [] }
  const until = Date.now() + seconds * 1000
  let shot = false
  while (Date.now() < until) {
    const text = await page.locator('.subtitle').textContent().catch(() => '')
    if (text && seen.subtitles.at(-1) !== text) seen.subtitles.push(text)
    const notice = await page.locator('.notice').textContent().catch(() => null)
    if (notice && !seen.status.includes(notice)) seen.status.push(notice)
    if (!shot && text && seen.subtitles.length > 1) {
      shot = true
      await page.screenshot({ path: join(out, `${name}.png`) })
    }
    await sleep(150)
  }
  if (!shot) await page.screenshot({ path: join(out, `${name}.png`) })
  seen.mics = await page.locator('select option').count()
  seen.changes = await page.evaluate(() => window.__said)
  seen.live = await page.locator('.face, .scene').getAttribute('data-live')
  if (inCall) await inCall()
  await page.getByRole('button', { name: '끊기' }).click()
  return seen
}

try {
  const ringing = await windowOf('ringing')
  await ringing.locator('h1').waitFor()
  await ringing.screenshot({ path: join(out, 'ringing.png') })
  const main = await windowOf('app')
  await main.locator('.app[data-connected="true"]').waitFor({ timeout: 30_000 })
  for (let i = 0; i < 100 && (await stateOf(main)).call.blocked !== ''; i += 1) await sleep(200)
  result.voice = (await stateOf(main)).voice

  // 같이 있기: 누르고 말하기.
  await main.evaluate(() => window.companion.overlay.toggle())
  const overlay = await windowOf('overlay')
  const talk = overlay.getByTestId('overlay-talk')
  await talk.waitFor({ timeout: 30_000 })
  await sleep(2000)
  const before = (await events(main)).filter((event) => event.type === 'input.accepted').length
  await talk.hover()
  await overlay.mouse.down()
  await sleep(13_000)
  await overlay.screenshot({ path: join(out, 'overlay-talk.png') })
  await overlay.mouse.up()
  await sleep(4000)
  const said = (await events(main)).filter((event) => event.type === 'input.accepted')
  result.pushToTalk = { added: said.length - before, last: said.at(-1)?.text, channel: said.at(-1)?.channel }

  result.voiceCall = await call(main, false, 30, 'call-voice', async () => {
    result.overlayInCall = await overlay.getByTestId('overlay-in-call').isVisible()
    await overlay.screenshot({ path: join(out, 'overlay-in-call.png') })
  })
  result.videoCall = await call(main, true, 20, 'call-video')
  await main.evaluate(() => window.companion.overlay.toggle())

  // 놀러 가 있는 중에 통화를 건다(방문은 끝난다).
  await main.getByRole('button', { name: '놀러 가기' }).click()
  await main.locator('button.place:not([disabled])').first().click()
  await main.getByRole('button', { name: '← 나가기' }).waitFor()
  await sleep(1500)
  const dialled = await main.evaluate(() => window.companion.call.dial(false))
  await sleep(6000)
  await main.screenshot({ path: join(out, 'visit-called.png') })
  const call3 = await windowOf('call')
  await call3.getByRole('button', { name: '끊기' }).click()
  await sleep(2000)
  await main.screenshot({ path: join(out, 'visit-after.png') })
  result.visit = { dialled: dialled.ok, sceneLeft: await main.getByRole('button', { name: '← 나가기' }).count() === 0,
    order: (await events(main)).filter((event) => /^(visit|call)\.(started|ended)$/.test(event.type)).slice(-4)
      .map((event) => event.type) }

  await main.keyboard.press('Control+2')
  await main.getByTestId('call-entry').first().waitFor()
  result.callList = await main.getByTestId('call-entry').allTextContents()
  await main.screenshot({ path: join(out, 'calls.png') })
  await main.getByTestId('call-entry').last().locator('.entry').click()
  await sleep(1500)
  await main.screenshot({ path: join(out, 'calls-opened.png') })
  await sleep(1500)
  const log = await events(main)
  result.events = log.filter((event) => /^call\./.test(event.type) || event.type === 'reply.truncated' || event.channel === 'call')
    .map((event) => ({ type: event.type, text: event.text, truncated: event.truncated, duration_s: event.duration_s }))
  result.after = (await stateOf(main)).call.phase
} finally {
  writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 2))
  await app.close().catch(() => {})
}
console.log(JSON.stringify(result, null, 1))

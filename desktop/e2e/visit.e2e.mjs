// 놀러 가기 장면 E2E 한 판: 두 장소 × 시간대 4개 + 비 오는 낮을 캡처하고, 시차·마우스 올림·빛 층을 확인한다.
//   npm run build && node e2e/visit.e2e.mjs --pack <팩 폴더> --out <결과 폴더> [--display secondary|hidden] [--model <Live2D 폴더>] [--frames]
// CI는 저장소의 작은 시험 장면 팩(tests/fixtures/scene-pack)과 --display hidden으로 돌리고, Live2D 확인은 모델이 없어 건너뛴다(skip).
// 실제 마우스를 쓰지 않는다: 입력은 Playwright(CDP)로만 보낸다. 창은 COMPANION_TEST_DISPLAY=secondary로
// 보조 디스플레이에 포커스 없이 띄우고, 창이 주 화면(x<1920)에 있으면 바로 닫고 실패로 끝낸다.
// 엔진 시계 대신 COMPANION_VISIT_FORCE로 시간대·날씨를 고정한다(main/visit/visit.ts).
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { _electron } from 'playwright-core'
import electron from 'electron'
import { keepFrames } from './frames.mjs'

const { values } = parseArgs({ options: { pack: { type: 'string' }, out: { type: 'string' }, primary: { type: 'boolean' }, model: { type: 'string' }, display: { type: 'string' }, frames: { type: 'boolean' } } })
const display = values.display ?? 'secondary'
if (display !== 'secondary' && display !== 'hidden') throw new Error('--display는 secondary 또는 hidden')
const out = resolve(values.out ?? 'visit-e2e-out')
const data = join(out, 'data')
rmSync(data, { recursive: true, force: true })
mkdirSync(data, { recursive: true })
writeFileSync(join(data, 'app-settings.json'), JSON.stringify({ onboarded: true }))
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const report = { checks: [], console: [], shots: [] }
const check = (name, ok, detail = '') => { report.checks.push({ name, ok, detail }); if (!ok) console.error('FAIL', name, detail) }
const force = (state) => JSON.stringify({ open: true, present: true, ...state })

// 개인 시험 모델(--model <model3.json이 든 폴더>)은 임시 팩 복사본에만 넣고 끝나면 지운다. 저장소에는 절대 넣지 않는다.
const tmpPack = join(out, 'pack-tmp')
rmSync(tmpPack, { recursive: true, force: true })
cpSync(resolve(values.pack ?? ''), tmpPack, { recursive: true })
if (values.model) cpSync(resolve(values.model), join(tmpPack, 'avatar', 'model', 'model'), { recursive: true })
const withModel = Boolean(values.model)

const app = await _electron.launch({
  executablePath: electron, args: [root, '--mute-audio'], cwd: root,
  env: { ...process.env, COMPANION_FEATURES: 'all', COMPANION_CHARACTER: fileURLToPath(new URL('../../engine/tests/fixtures/characters/seoha.json', import.meta.url)), COMPANION_USER_DATA: data, COMPANION_RESPONDER: 'echo', COMPANION_PACK_DIR: tmpPack,
    COMPANION_VISIT_FORCE: force({ light: 'day' }), COMPANION_TEST_DISPLAY: process.env.COMPANION_TEST_DISPLAY ?? 'secondary' },
})
let page
try {
  for (let i = 0; i < 200 && !page; i += 1) {
    page = app.windows().find((candidate) => !candidate.isClosed() && candidate.url().includes('/app/index.html'))
    if (!page) await sleep(100)
  }
  if (!page) throw new Error('no app window')
  await keepFrames(app)
  page.on('console', (message) => message.type() === 'error' && report.console.push(message.text()))
  page.on('pageerror', (error) => report.console.push(`pageerror ${error.message}`))

  // 창 위치 확인: 주 화면에 떠 있으면 즉시 중단(소유자가 다른 작업 중이다).
  const where = await app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/app/'))
    return { bounds: win.getBounds(), visible: win.isVisible(), displays: screen.getAllDisplays().map((d) => d.bounds) }
  })
  const secondary = display === 'secondary' && where.displays.length > 1
  if (!values.primary && secondary && where.bounds.x < 1920) {
    check('창이 보조 화면에 있다', false, JSON.stringify(where))
    throw new Error('window on primary display')
  }
  check('창이 주 화면에 보이지 않는다', !secondary ? !where.visible : where.bounds.x >= 1920, JSON.stringify(where))
  if (!withModel) report.skipped = ['Live2D 서하가 선다', '발밑 그림자']   // 모델이 없는 환경(CI)에서는 건너뛴다
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/app/'))
    win.setContentSize(1080, 608)
  })
  await sleep(600)

  const goto = async () => {
    if (!(await page.locator('.visit').isVisible().catch(() => false))) await page.getByRole('button', { name: /놀러 가기/ }).first().click()
    await page.locator('.visit').waitFor()
  }
  const setForce = (state) => app.evaluate((_, value) => { process.env.COMPANION_VISIT_FORCE = value }, force(state))
  const shot = async (name) => { const path = join(out, `${name}.png`); await page.screenshot({ path }); report.shots.push(name) }

  async function visit(place, state, name, extra) {
    await setForce(state)
    await goto()
    await page.locator(`button.place[data-place="${place}"]:not([disabled])`).click()
    await page.locator('[data-testid="scene"]').waitFor()
    await sleep(900)                                   // 문이 열리는 0.6초 뒤
    check(`${name}: 시간대`, (await page.locator('[data-testid="scene"]').getAttribute('data-light')) === state.light)
    check(`${name}: 깊이층 3장`, (await page.locator('.layer').count()) === 3)
    if (withModel) {
      const live = await page.locator('[data-testid="scene-character"][data-live="true"]').waitFor({ timeout: 15000 }).then(() => true, () => false)
      check(`${name}: Live2D 서하가 선다`, live)
      check(`${name}: 발밑 그림자`, live && (await page.locator('.foot-shadow').count()) === 1)
      await sleep(900)
    }
    check(`${name}: 도형 대역이 없다`, (await page.locator('.character .head, .character .torso, .character .figure').count()) === 0)
    await shot(name)
    if (extra) await extra()
    await page.getByRole('button', { name: /나가기/ }).click()
    await page.locator('[data-testid="scene"]').waitFor({ state: 'detached', timeout: 8000 })
  }

  for (const place of ['shop', 'home']) {
    for (const light of ['day', 'late', 'evening', 'night']) {
      await visit(place, { light }, `${place}-${light}`, light !== 'day' || place !== 'shop' ? null : async () => {
        // 시차: 커서를 양쪽 끝으로 보내 앞층이 12px를 넘지 않게 움직이는지 본다.
        const offset = async () => page.evaluate(() => {
          const matrix = new DOMMatrix(getComputedStyle(document.querySelector('.layer.front')).transform)
          return [matrix.m41, matrix.m42]
        })
        // CI의 소프트웨어 렌더링은 프레임이 초당 몇 장뿐이라(raf 측정 참고) 이동이 가라앉을 때까지 기다린다.
        const settle = async () => {
          let last = await offset()
          for (let i = 0; i < 20; i += 1) {
            await sleep(1000)
            const now = await offset()
            if (Math.hypot(now[0] - last[0], now[1] - last[1]) < 0.05) return now
            last = now
          }
          return last
        }
        await page.mouse.move(2, 2)
        const left = await settle()
        const size = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
        await page.mouse.move(size.width - 4, size.height - 4)
        const right = await settle()
        const travel = Math.hypot(right[0] - left[0], right[1] - left[1])
        const probe = await page.evaluate(() => new Promise((done) => { let n = 0; const t = performance.now(); const f = () => { n += 1; performance.now() - t < 500 ? requestAnimationFrame(f) : done({ raf: n, vis: document.visibilityState, px: document.querySelector('.stage')?.style.getPropertyValue('--px'), w: innerWidth, h: innerHeight }) }; requestAnimationFrame(f) }))
        check('시차: 앞층이 움직인다', travel > 4, `이동 ${travel.toFixed(1)}px ${JSON.stringify(probe)}`)
        check('시차: 앞층이 12px를 넘지 않는다', Math.abs(left[0]) <= 12.2 && Math.abs(right[0]) <= 12.2 && Math.abs(left[1]) <= 12.2 && Math.abs(right[1]) <= 12.2, `${left} ${right}`)
        await shot('shop-day-parallax-right')
        // 마우스 올림: 윤곽(그림 보임)과 이름.
        const kettle = page.locator('[data-object="counter_kettle"]')
        await kettle.hover({ force: true })
        const opaque = async (selector) => {   // 느린 러너에서는 전환이 늦게 끝나므로 최대 6초까지 기다린다
          for (let i = 0; i < 24; i += 1) {
            if (Number(await kettle.locator(selector).evaluate((el) => getComputedStyle(el).opacity)) > 0.9) return true
            await sleep(250)
          }
          return false
        }
        check('호버: 이름이 보인다', await opaque('.tag'))
        check('호버: 윤곽 그림이 보인다', await opaque('img'))
        await shot('shop-day-hover')
        // V7: 물건을 누르면 서하가 반응한다(CI에서는 echo 응답이 말풍선으로 오는지만 본다).
        await kettle.click({ force: true })
        const reacted = await page.locator('.scene-bubbles li.seoha').first().waitFor({ timeout: 20000 }).then(() => true, () => false)
        check('V7: 물건을 누르면 서하의 응답이 온다', reacted)
        await shot('shop-day-pressed')
        check('빛 층: 햇빛 띠·먼지 캔버스·김', (await page.locator('[data-testid="beams"]').count()) === 1
          && (await page.locator('[data-testid="light-canvas"]').count()) === 1 && (await page.locator('[data-testid="steam"]').count()) === 1)
      })
    }
  }
  // 10초 영상: 가게 저녁에서 커서를 천천히 훑으며 0.25초 간격으로 캡처한다(프레임은 GIF로 합친다).
  await visit('shop', { light: 'late' }, 'shop-late-cat', async () => {
    check('먼지: 스프라이트로 그려진다', (await page.locator('.cat-sprite').count()) === 1)
    const frames = join(out, 'frames')
    if (values.frames) mkdirSync(frames, { recursive: true })
    const started = Date.now()
    for (let i = 0; values.frames && Date.now() - started < 10000; i += 1) {
      const t = (Date.now() - started) / 10000
      await page.mouse.move(40 + t * 960, 80 + Math.sin(t * 6) * 200)
      await page.screenshot({ path: join(frames, `f${String(i).padStart(3, '0')}.png`) })
      await sleep(120)
    }
    report.frames = values.frames ? readdirSync(frames).length : 0
    await page.mouse.move(10, 600)
    const cat = page.locator('[data-object="dust"]')
    await cat.hover({ force: true })   // 먼지가 걷는 중이면 '안정' 대기가 끝나지 않는다
    check('먼지: 마우스 올리면 이름', Number(await cat.locator('.tag').evaluate((el) => getComputedStyle(el).opacity)) > 0.9)
    await shot('shop-late-cat-hover')
  })
  await visit('shop', { light: 'day', sky: 'rain' }, 'shop-day-rain', async () => {
    check('비: 창 캔버스에 비가 있다', (await page.locator('[data-testid="light-canvas"]').getAttribute('data-rain')) === 'true')
  })
  await visit('home', { light: 'evening', sky: 'rain' }, 'home-evening-rain')
  // 나가는 장면: 바깥이 잠깐 보인다.
  await setForce({ light: 'evening' })
  await goto()
  await page.locator('button.place[data-place="shop"]:not([disabled])').click()
  await page.locator('[data-testid="scene"]').waitFor()
  await sleep(900)
  await page.getByRole('button', { name: /나가기/ }).click()
  await sleep(160)
  // V9: 가게를 나가면 그라디언트가 아니라 골목에서 본 가게 정면 그림이 보인다.
  const outsideImage = await page.locator('.outside').getAttribute('data-image')
  const outsideShown = await page.locator('.outside').evaluate((el) => getComputedStyle(el).backgroundImage.includes('outside-'))
  check('V9: 나갈 때 바깥 그림(가게 정면)이 보인다', outsideImage === 'yes' && outsideShown, { outsideImage, outsideShown })
  await shot('exit-outside')
  await page.locator('[data-testid="scene"]').waitFor({ state: 'detached', timeout: 8000 })
  check('콘솔 오류 없음', report.console.length === 0, report.console.join(' | '))
} catch (error) {
  report.error = String(error)
  console.error(error)
} finally {
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2))
  await app.close().catch(() => {})
  rmSync(tmpPack, { recursive: true, force: true })   // 개인 모델 복사본을 남기지 않는다
}
const failed = report.checks.filter((c) => !c.ok)
console.log(`${report.checks.length - failed.length}/${report.checks.length} 통과, 캡처 ${report.shots.length}장 → ${out}`)
process.exit(failed.length || report.error ? 1 : 0)

// 메신저·통화·피드·서재 화면 E2E(제품 품질 기준 M1~M8). 앱을 한 번 띄워 모든 화면을 변형(밝음·어두움·배율·폭·움직임 줄이기)별로 캡처한다.
//   npm run build && node e2e/messenger.e2e.mjs --out <폴더> [--pack <팩>] [--display secondary|hidden]
// 화면 규칙(소유자 지시): 기본은 secondary(보조 디스플레이에 showInactive). 보조 화면이 세로 1080폭이라 더 넓은 캡처
// (1280·1920·150% 배율의 CSS 900px)는 --display hidden으로 숨긴 창을 capturePage로 찍는다.
// - 응답기는 echo(모델 호출 없음). 데이터는 --out/data에만 쓰고 팩은 읽기만 한다(기본: 엔진 시험 팩).
// - 사용자 화면을 가리지 않는다: COMPANION_E2E_WINDOWS로 보조 디스플레이에 포커스 없이 띄우거나, 없으면 숨기고
//   webContents.capturePage로 캡처한다. 입력은 Playwright(CDP)만 쓰고 OS 마우스·키보드는 쓰지 않는다.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { _electron } from 'playwright-core'
import electron from 'electron'

const { values } = parseArgs({ options: { pack: { type: 'string' }, out: { type: 'string' }, display: { type: 'string' } } })
const display = values.display ?? 'secondary'
if (display !== 'secondary' && display !== 'hidden') throw new Error('--display는 secondary 또는 hidden')
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const out = resolve(values.out ?? 'e2e-out')
const data = join(out, 'data')
rmSync(data, { recursive: true, force: true })
mkdirSync(data, { recursive: true })
writeFileSync(join(data, 'app-settings.json'), JSON.stringify({ onboarded: true }))
const pack = resolve(values.pack ?? join(root, '..', 'engine', 'tests', 'fixtures', 'pack'))
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const log = []
const checks = []
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail }); if (!ok) console.log(`FAIL ${name} ${detail}`) }

// 앞부분은 감춘 기능(피드 등)까지 켜고 보고, 마지막에 기본값(대화만)으로 다시 켜서 본다.
const launch = (features) => _electron.launch({
  executablePath: electron,
  args: [root, '--mute-audio'],
  cwd: root,
  env: { ...process.env, COMPANION_FEATURES: features, COMPANION_USER_DATA: data, COMPANION_RESPONDER: 'echo', COMPANION_VOICE_ENGINE: 'fake',
    COMPANION_PACK_DIR: pack, COMPANION_TEST_DISPLAY: display },
})
let app = await launch('all')

async function mainPage() {
  let found
  for (let i = 0; i < 300 && !found; i += 1) {
    found = app.windows().find((candidate) => candidate.url().includes('/app/index.html'))
    if (!found) await sleep(100)
  }
  found.on('console', (m) => log.push(`${m.type()} ${m.text()}`))
  found.on('pageerror', (e) => log.push(`pageerror ${e.message}`))
  await guardPrimary()
  await found.locator('.app[data-connected="true"]').waitFor({ timeout: 60_000 })
  await guardPrimary()
  return found
}

/** 보이는 창이 주 디스플레이에 걸치면 바로 앱을 닫고 실패로 끝낸다. */
const onPrimary = () => app.evaluate(({ BrowserWindow, screen }) => {
  const p = screen.getPrimaryDisplay().bounds
  return BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.isVisible()).some((w) => {
    const b = w.getBounds()
    return b.x < p.x + p.width && b.x + b.width > p.x && b.y < p.y + p.height && b.y + b.height > p.y
  })
})
async function guardPrimary() {
  if (await onPrimary()) {
    console.error('FAIL 창이 주 디스플레이에 떴다. 앱을 닫는다.')
    await app.evaluate(({ app: a }) => a.exit(1)).catch(() => {})
    process.exit(1)
  }
}
await guardPrimary()

try {
  let page = await mainPage()

  /** 창 크기(DIP)와 배율(Chromium 확대)을 바꾼다. CSS 너비 = 창 너비 / 배율. */
  const setView = async (width, height, zoom = 1) => {
    const got = await app.evaluate(({ BrowserWindow, screen }, [w, h, z, hidden]) => {
      const win = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/app/'))
      // secondary에서는 보조 작업 영역을 넘기지 않는다(넘으면 주 화면에 걸칠 수 있다).
      const area = hidden ? null : screen.getAllDisplays().find((d) => d.id !== screen.getPrimaryDisplay().id)?.workArea
      const cw = area ? Math.min(w, area.width) : w
      const ch = area ? Math.min(h, area.height) : h
      win.setContentSize(cw, ch)
      win.webContents.setZoomFactor(z)
      return [cw, ch]
    }, [width, height, zoom, display === 'hidden'])
    if (got[0] !== width) log.push(`warn 폭 ${width}px는 ${got[0]}px로 줄였다(--display hidden이면 그대로)`)
    await guardPrimary()
  }
  const shot = async (dir, name) => {
    await guardPrimary()
    // 숨긴 창은 그릴 일이 없으면 이전 프레임을 돌려주므로 두 프레임을 기다린 뒤 찍는다.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    mkdirSync(join(out, dir), { recursive: true })
    const base64 = await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/app/'))
      return (await win.webContents.capturePage()).toPNG().toString('base64')
    })
    writeFileSync(join(out, dir, `${name}.png`), Buffer.from(base64, 'base64'))
  }
  const go = (label) => page.locator('.rail .nav', { hasText: label }).first().click()
  /** 가로로 넘치거나 겹쳐 무너졌는지 본다. */
  const fits = async (tag) => {
    const info = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth,
      rail: document.querySelector('.rail')?.getBoundingClientRect().width }))
    check(`${tag}: 가로 넘침 없음`, info.sw <= info.iw, JSON.stringify(info))
  }

  // ---- 1. 밝은 테마 1280×800, 전체 흐름 ----
  await setView(1280, 800)
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' })
  await sleep(800)
  const presence = await page.locator('[data-testid="presence"]').textContent().catch(() => '')
  await go('통화'); await sleep(400); await shot('light', 'calls-empty')
  check('통화 빈 상태가 통화 걸기를 안내', await page.locator('.calls-empty button.primary').count() === 1)
  await go('피드'); await page.locator('.post').nth(1).waitFor({ timeout: 30_000 }); await sleep(800); await shot('light', 'feed')
  const post = page.locator('.post').nth(1)
  await post.scrollIntoViewIfNeeded()
  const ratio = await page.locator('.post .frame').evaluateAll((frames) => frames.map((f) => Math.round(f.clientWidth / f.clientHeight * 100) / 100))
  check('피드 사진 비율이 4:5~1.91:1 안(자리 표시는 1:1)', ratio.every((r) => r >= 0.79 && r <= 1.92), JSON.stringify(ratio))
  check('자리 표시 사진은 1:1 옅은 칸', await post.locator('.frame .holder').count() > 0)
  await post.locator('.like').click(); await sleep(150); await shot('light', 'feed-liked')
  check('좋아요가 눌림 상태', await post.locator('.like[aria-pressed="true"]').count() === 1)
  await post.locator('.frame').dblclick(); await sleep(300); await shot('light', 'feed-burst')
  const input = post.getByLabel('댓글', { exact: true })
  await input.fill('사진 예쁘다'); await input.press('Enter')
  await sleep(2500); await post.scrollIntoViewIfNeeded(); await shot('light', 'feed-comment')
  const captionBg = await page.locator('.post-caption').first().evaluate((el) => getComputedStyle(el).backgroundColor)
  check('캡션이 사진 위 띠가 아니다(바탕 없음)', captionBg === 'rgba(0, 0, 0, 0)', captionBg)

  await go('메시지'); await sleep(500); await shot('light', 'chat-empty')
  check('대화 시작 카드(맨 위)', await page.locator('[data-testid="intro"]').count() === 1)
  const box = page.getByLabel('메시지 입력')
  await box.fill('안녕, 오늘 뭐 했어?'); await box.press('Enter')
  await sleep(300); await shot('light', 'chat-sending')
  await page.locator('.line.seoha .bubble:not(.typing)').first().waitFor({ timeout: 60_000 })
  await sleep(1500)
  await box.fill('첫 줄\n둘째 줄\n셋째 줄'); await shot('light', 'chat-multiline')
  check('입력창이 여러 줄로 자란다', await box.evaluate((el) => el.clientHeight) > 60)
  check('보내기 버튼 활성', await page.locator('.composer .send:not(:disabled)').count() === 1)
  await box.fill('')
  check('빈 입력이면 보내기 비활성', await page.locator('.composer .send:disabled').count() === 1)
  // 붙여넣기 사진 미리보기(합성 클립보드 이벤트)
  await box.focus()
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 120; canvas.height = 90
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#9bb'; ctx.fillRect(0, 0, 120, 90)
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/png'))
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'p.png', { type: 'image/png' }))
    document.querySelector('.composer textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await sleep(300); await shot('light', 'chat-paste')
  check('붙여넣은 사진 미리보기', await page.locator('[data-testid="pasted"] img').count() === 1)
  await page.locator('[data-testid="pasted"] li button').click()
  await box.fill('퇴근하고 뭐 해?'); await box.press('Enter')
  await sleep(500); await shot('light', 'chat-typing')
  await sleep(3500); await shot('light', 'chat')
  check('머리글이 사람 말 상태', presence && !/^\s*$/.test(presence) && !/_/.test(presence) && !/가게/.test(presence), presence)
  // 시험 팩에는 프로필 사진이 없다: 글자 원(그라데이션)이어야 하고, 사이드바 맨 위에는 얼굴이 없다.
  check('사진이 없으면 글자 원', await page.locator('.who .avatar:not(:has(img))').count() === 1)
  check('사이드바 맨 위에 캐릭터 얼굴이 없다', await page.locator('.rail .avatar').count() === 0)

  // 사진 메시지는 엔진이 먼저 보낼 때만 생긴다. 모양만 보려고 같은 마크업을 끼워 넣는다.
  const photoUrl = await page.evaluate(async () => Object.values((await window.companion.state.snapshot()).data.state.pack.photos)[0].url)
  await page.evaluate((url) => {
    const rows = document.querySelector('.messages')
    const line = document.createElement('div')
    line.className = 'line seoha first'
    line.style.cssText = 'width:100%;max-width:820px;align-self:center;margin-top:12px;flex:none'
    line.innerHTML = `<span class="face"></span><button type="button" class="photo"><img src="${url}" alt=""></button>`
    rows.appendChild(line)
    rows.scrollTop = rows.scrollHeight
  }, photoUrl)
  await sleep(300); await shot('light', 'chat-photo')
  await go('서재'); await sleep(500); await shot('light', 'study')
  await fits('밝음 1280')

  // ---- 2. 변형: 폭·배율·어두움·움직임 줄이기. 화면 4개를 한 벌씩 ----
  const variants = [
    { dir: 'dark', w: 1280, h: 800, zoom: 1, dark: true },
    { dir: 'w900', w: 900, h: 700, zoom: 1, dark: false },
    { dir: 'w1920', w: 1920, h: 1000, zoom: 1, dark: false },
    { dir: 'zoom150-w900', w: 1350, h: 900, zoom: 1.5, dark: true }, // CSS 폭 900px
    { dir: 'reduced-motion', w: 1280, h: 800, zoom: 1, dark: false, reduce: true },
  ]
  for (const v of variants) {
    await setView(v.w, v.h, v.zoom)
    await page.emulateMedia({ colorScheme: v.dark ? 'dark' : 'light', reducedMotion: v.reduce ? 'reduce' : 'no-preference' })
    await sleep(500)
    for (const [label, name] of [['통화', 'calls'], ['피드', 'feed'], ['메시지', 'chat'], ['서재', 'study']]) {
      await go(label); await sleep(500)
      if (name === 'feed') await page.locator('.post').first().scrollIntoViewIfNeeded()
      await shot(v.dir, name)
      await fits(`${v.dir} ${name}`)
    }
    if (v.reduce) {
      await go('메시지')
      await page.locator('.chat').waitFor({ state: 'visible' })
      await box.fill('움직임 줄이기 확인'); await box.press('Enter')
      await page.waitForFunction(() => [...document.querySelectorAll('.line.you .bubble:not(.still)')].length > 0, null, { timeout: 5000 }).catch(() => {})
      const names = await page.locator('.line.you .bubble:not(.still)').evaluateAll((els) => els.map((el) => getComputedStyle(el).animationName))
      check('움직임 줄이기: 말풍선은 투명도만(fade)', names.length > 0 && names.every((n) => n === 'fade' || n === 'none'), JSON.stringify(names))
    }
  }

  // ---- 3. 이름 바꾸기(docs/desktop/design/names.md 7절 4번): 다시 켜지 않고 바뀌고, 다시 켜도 남는다 ----
  await setView(1280, 800)
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' })
  const title = () => app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/app/')).getTitle())
  const openSettings = async () => {
    await go('서재')
    await page.getByRole('tab', { name: '설정' }).click()
    await page.getByLabel('캐릭터 이름', { exact: true }).and(page.locator(':enabled')).waitFor({ timeout: 60_000 })
  }
  const rename = async (label, value) => {
    const field = page.getByLabel(label, { exact: true })
    await field.fill(value); await field.press('Enter')
    await sleep(700)
    return field.inputValue()
  }
  const named = async (tag) => {
    await go('메시지'); await sleep(500)
    check(`${tag}: 머리글`, await page.locator('.who h1').textContent() === '지호')
    check(`${tag}: 말풍선 영역`, await page.locator('.messages[aria-label="지호와 나눈 메시지"]').count() === 1)
    check(`${tag}: 창 제목`, await title() === '우리 집', await title())
  }
  await openSettings()
  const refused = await rename('캐릭터 이름', '마르타')
  check('주변 사람 이름은 거부하고 되돌린다', refused !== '마르타'
    && await page.getByText('주변 사람 이름과 같아요').count() === 1, refused)
  await rename('캐릭터 이름', '지호')
  await rename('앱 이름', '우리 집')
  await shot('light', 'study-names')
  await named('바꾼 직후')
  await shot('light', 'chat-renamed')
  await app.evaluate(({ app: a }) => a.quit()).catch(() => {})
  await app.close().catch(() => {})
  app = await launch('')
  page = await mainPage()
  await named('다시 켠 뒤')

  // ---- 4. 기본값: 대화(메시지·음성 통화)만 보인다(docs/desktop/design/features.md) ----
  const labels = await page.locator('.rail .label').allTextContents()
  check('레일은 메시지·통화·서재뿐', JSON.stringify(labels) === JSON.stringify(['메시지', '통화', '서재']), JSON.stringify(labels))
  check('머리글에 음성 통화만 있다', await page.getByRole('button', { name: '음성 통화', exact: true }).count() === 1
    && await page.getByRole('button', { name: '영상 통화' }).count() === 0)
  await shot('light', 'focus-chat')
  await page.keyboard.press('Control+2'); await sleep(300)
  check('통화 화면에 영상 통화가 없다', await page.locator('.calls').count() === 1
    && await page.locator('.calls').getByText('영상 통화').count() === 0)
  await shot('light', 'focus-calls')
  await page.keyboard.press('Control+3'); await sleep(500)
  check('Ctrl+3은 서재', await page.locator('main header h1').textContent() === '서재')
  for (const tab of ['캐릭터', '설정', '정보']) {
    await page.getByRole('tab', { name: tab }).click(); await sleep(400)
    const text = await page.locator('main').innerText()
    check(`서재 ${tab}에 감춘 기능 이름이 없다`, !/같이 있기|놀러 가기|피드|SNS|새 글을|영상 통화/.test(text))
    await shot('light', `focus-study-${tab}`)
  }
  check('같이 있기 단축키를 잡지 않는다', await app.evaluate(({ globalShortcut }) =>
    ['Control+Alt+S', 'Control+Alt+H', 'Control+Alt+Space'].every((key) => !globalShortcut.isRegistered(key))))
  const refusals = await page.evaluate(async () => {
    await window.companion.overlay.toggle()
    const feed = await window.companion.feed.request({ op: 'list', account: 'shop', limit: 5 })
    return { feed: feed.ok, overlay: (await window.companion.state.snapshot()).data.state.overlay.open }
  })
  check('감춘 기능의 요청은 거절한다', !refusals.feed && !refusals.overlay, JSON.stringify(refusals))
  await go('메시지')
  const field = page.getByLabel('메시지 입력')
  await field.fill('대화만 켠 상태에서도 답해 줘'); await field.press('Enter')
  const answered = await page.locator('.line.seoha .bubble:not(.typing)', { hasText: '대화만 켠 상태에서도' }).last()
    .waitFor({ timeout: 60_000 }).then(() => true, () => false)
  check('대화는 그대로 된다', answered)
  writeFileSync(join(out, 'checks.json'), JSON.stringify(checks, null, 1))
  console.log(`${checks.filter((c) => c.ok).length}/${checks.length} 통과`)
} finally {
  writeFileSync(join(out, 'console.json'), JSON.stringify(log, null, 1))
  const errors = log.filter((line) => line.startsWith('error') || line.startsWith('pageerror'))
  if (errors.length) console.log(errors.slice(0, 10).join('\n'))
  await app.evaluate(({ app: a }) => a.quit()).catch(() => {})
  await app.close().catch(() => {})
  process.exitCode = checks.some((c) => !c.ok) || log.some((l) => l.startsWith('pageerror')) ? 1 : 0
}

// 채팅 사진 E2E(docs/desktop/design/images.md 8절): 고르기, 붙여넣기, 끌어다 놓기, 줄여 저장, 보내기, 크게 보기, 지우기.
//   npm run build && node e2e/photos.e2e.mjs --out <폴더> [--display secondary|hidden]
// - 응답기는 echo라 OpenAI를 부르지 않는다. 사진은 화면의 canvas로 그린 도형이다.
// - 입력은 Playwright(CDP)만 쓰고 OS 마우스·키보드는 쓰지 않는다. 창은 숨기거나 보조 화면에 띄운다.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { _electron } from 'playwright-core'
import electron from 'electron'
import { keepFrames } from './frames.mjs'

const { values } = parseArgs({ options: { out: { type: 'string' }, display: { type: 'string' } } })
const display = values.display ?? 'hidden'
if (display !== 'secondary' && display !== 'hidden') throw new Error('--display는 secondary 또는 hidden')
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const out = resolve(values.out ?? 'e2e-out/photos')
const data = join(out, 'data')
rmSync(data, { recursive: true, force: true })
mkdirSync(data, { recursive: true })
writeFileSync(join(data, 'app-settings.json'), JSON.stringify({ onboarded: true, doNotDisturb: true }))

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const checks = []
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${ok ? '' : detail}`) }
const until = async (name, read, want = true, tries = 150) => {
  let got
  for (let i = 0; i < tries; i += 1) {
    try { got = await read() } catch { got = undefined }
    if (got === want) break
    await sleep(100)
  }
  check(name, got === want, `${JSON.stringify(got)} (기대 ${JSON.stringify(want)})`)
}

const start = (responder) => _electron.launch({
  executablePath: electron,
  args: [root, '--mute-audio'],
  cwd: root,
  env: { ...process.env, COMPANION_USER_DATA: data, COMPANION_RESPONDER: responder, COMPANION_VOICE_ENGINE: 'fake',
    COMPANION_TEST_DISPLAY: display },
})
const launch = async (responder) => {
  const started = await start(responder)
  await keepFrames(started)
  return started
}
async function mainPage() {
  let page
  for (let i = 0; i < 300 && !page; i += 1) {
    page = app.windows().find((candidate) => candidate.url().includes('/app/index.html'))
    if (!page) await sleep(100)
  }
  page.on('pageerror', (error) => check(`화면 오류 없음: ${error.message}`, false))
  page.on('console', (message) => { if (/Content Security Policy/.test(message.text())) check(`CSP 위반 없음: ${message.text()}`, false) })
  await page.locator('.app[data-connected="true"]').waitFor({ timeout: 60_000 })
  return page
}
let app = await launch('echo')

try {
  let page = await mainPage()
  if (await app.evaluate(({ BrowserWindow, screen }) => {
    const p = screen.getPrimaryDisplay().bounds
    return BrowserWindow.getAllWindows().some((w) => w.isVisible() && w.getBounds().x < p.x + p.width && w.getBounds().x >= p.x)
  })) throw new Error('창이 주 디스플레이에 떴다')

  const shot = async (name) => {
    // 숨긴 창은 그릴 일이 없으면 이전 프레임을 돌려주므로 두 프레임을 기다린 뒤 두 번 찍는다.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    await sleep(350)
    const base64 = await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/app/'))
      await window.webContents.capturePage()
      return (await window.webContents.capturePage()).toPNG().toString('base64')
    })
    writeFileSync(join(out, `${name}.png`), Buffer.from(base64, 'base64'))
  }

  /** 도형을 그린 그림. */
  const draw = async (type, width, height, color) => Buffer.from(await page.evaluate(([t, w, h, c]) => {
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const g = canvas.getContext('2d')
    g.fillStyle = '#f4f1ea'
    g.fillRect(0, 0, w, h)
    g.fillStyle = c
    g.beginPath()
    g.arc(w * 0.35, h * 0.45, Math.min(w, h) * 0.22, 0, Math.PI * 2)
    g.fill()
    g.fillRect(w * 0.55, h * 0.3, w * 0.3, h * 0.45)
    return canvas.toDataURL(t).split(',')[1]
  }, [type, width, height, color]), 'base64')

  /** JPEG에 "시계 방향으로 90도 돌려 보라"는 EXIF를 끼운다. */
  const rotated = (jpeg) => {
    const exif = Buffer.from([0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0, 0,
      0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0])
    return Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)])
  }
  const file = (name, mimeType, buffer) => ({ name, mimeType, buffer })
  const wide = file('wide.jpg', 'image/jpeg', rotated(await draw('image/jpeg', 2400, 1600, '#c0392b')))
  const png = file('blue.png', 'image/png', await draw('image/png', 600, 600, '#2c6fbb'))
  const webp = file('green.webp', 'image/webp', await draw('image/webp', 800, 500, '#2e8b57'))

  const room = page.locator('.room[data-active="true"]')
  const input = room.locator('textarea')
  const chooser = room.getByTestId('photo-input')
  const staged = room.locator('.pasted li')
  const status = () => room.locator('.pasted [role="status"]').textContent({ timeout: 500 })
  const sent = room.getByTestId('sent-photos')
  const chatDir = join(data, 'engine', 'characters', 'liria', 'images', 'chat')
  const stored = () => (existsSync(chatDir) ? readdirSync(chatDir).filter((name) => name.endsWith('.jpg')) : [])
  const size = (path) => app.evaluate(({ nativeImage }, p) => nativeImage.createFromPath(p).getSize(), path)

  // 1. 고르기, 미리 보기, 하나씩 빼기, 한도와 거절.
  await chooser.setInputFiles([wide, png])
  await until('고른 사진 두 장의 미리 보기', () => staged.count(), 2)
  check('첫 사진 전에 전송 안내', await room.getByText('사진은 OpenAI로 전송돼요.').count() === 1)
  check('고른 것만으로는 저장하지 않는다', stored().length === 0)
  await shot('1-staged')
  await room.getByRole('button', { name: '사진 2 빼기' }).click()
  await until('하나 빼면 한 장', () => staged.count(), 1)
  await chooser.setInputFiles([png, webp, png, webp])
  await until('네 장까지', () => staged.count(), 4)
  await until('넘치면 알린다', status, '사진은 한 번에 4장까지 보낼 수 있어요.')
  for (let i = 4; i > 0; i -= 1) await room.getByRole('button', { name: `사진 ${i} 빼기` }).click()
  await chooser.setInputFiles([file('x.svg', 'image/png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))])
  await until('SVG는 이름을 속여도 거절', status, 'PNG, JPEG, WebP 사진만 보낼 수 있어요.')
  await chooser.setInputFiles([file('broken.png', 'image/png', png.buffer.subarray(0, 40))])
  await until('깨진 파일', status, '사진을 열지 못했어요. 파일이 손상됐는지 확인해 주세요.')
  await chooser.setInputFiles([file('big.jpg', 'image/jpeg', Buffer.concat([wide.buffer, Buffer.alloc(21 * 1024 * 1024)]))])
  await until('큰 파일', status, '사진이 너무 커요. 20MB 이하 파일을 선택해 주세요.')
  check('거절한 파일은 목록에 없다', await staged.count() === 0)

  // 2. 방을 옮겼다 와도 섞이지 않는다.
  await chooser.setInputFiles([wide])
  await until('사진 한 장', () => staged.count(), 1)
  await page.locator('.rail .nav', { hasText: '친구' }).first().click()
  await page.getByRole('button', { name: '지우 추가' }).click()
  await page.locator('.rail .nav', { hasText: '채팅' }).first().click()
  await page.locator('.listpane').getByText('지우').first().click()
  await until('다른 방에는 고른 사진이 없다', () => staged.count(), 0)
  await page.locator('.listpane').getByText('리리아').first().click()
  await until('돌아오면 그대로', () => staged.count(), 1)

  // 3. 글 없이 보내기. 긴 변 1024, EXIF 회전 반영, 메타데이터 없음.
  await room.getByRole('button', { name: '전송' }).click()
  await until('보낸 말풍선', () => sent.locator('img').count(), 1)
  await until('미리 보기는 비운다', () => staged.count(), 0)
  await until('저장한 파일 하나', async () => stored().length, 1)
  const saved = join(chatDir, stored()[0])
  const dims = await size(saved)
  check('회전을 반영해 긴 변 1024', dims.width === 683 && dims.height === 1024, JSON.stringify(dims))
  check('EXIF가 없다', !readFileSync(saved).includes('Exif'))
  await until('화면은 pack://으로 읽는다', () => sent.locator('img').evaluate((img) => `${new URL(img.src).protocol}//${new URL(img.src).host} ${img.naturalHeight}`), 'pack://photo 1024')
  await until('답장이 사진을 받았다', () => room.locator('.line.seoha .bubble', { hasText: '[사진 1장]' }).count(), 1, 300)
  await until('채팅 목록의 마지막 말', async () => (await page.locator('.listpane').textContent()).includes('[사진 1장]'), true)

  // 4. 끌어다 놓기와 붙여넣기, 여러 장 묶음.
  await page.evaluate(async ([a, b]) => {
    const toFile = async (base64, name) =>
      new File([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], name, { type: 'image/png' })
    const active = document.querySelector('.room[data-active="true"]')
    const drop = new DataTransfer()
    drop.items.add(await toFile(a, 'drop.png'))
    active.querySelector('.chat').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: drop }))
    const clipboard = new DataTransfer()
    clipboard.items.add(await toFile(b, 'paste.png'))
    active.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }))
  }, [png.buffer.toString('base64'), png.buffer.toString('base64')])
  await until('놓고 붙인 사진 두 장', () => staged.count(), 2)
  check('안내는 처음 한 번만', await room.getByTestId('photo-notice').count() === 0)
  await input.fill('이 두 장도 봐')
  await input.press('Enter')
  await until('두 장 묶음', () => room.locator('.sent.many img').count(), 2)
  await until('글도 함께', () => room.locator('.line.you .bubble', { hasText: '이 두 장도 봐' }).count(), 1)
  await until('두 번째 답', () => room.locator('.line.seoha .bubble', { hasText: '[사진 2장]' }).count(), 1, 300)
  await shot('2-sent')

  // 5. 크게 보기.
  await room.locator('.sent.many button').first().click()
  await until('크게 보기', () => page.locator('.photo-viewer img').evaluate((img) => new URL(img.src).host), 'photo')
  check('넘겨 볼 수 있다', (await page.locator('.photo-viewer p').textContent()).includes('2 / 3'))
  await shot('3-viewer')
  await page.keyboard.press('Escape')
  await until('Esc로 닫는다', () => page.locator('.photo-viewer').count(), 0)

  // 6. 좁은 창과 어두운 테마.
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/app/'))
    window.setContentSize(420, 760)
  })
  await page.emulateMedia({ colorScheme: 'dark' })
  await sleep(500)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
  check('좁은 창에서 가로 넘침 없음', overflow)
  await shot('4-narrow-dark')

  await page.emulateMedia({ colorScheme: null })

  // 7. 지우면 파일도 없어진다.
  check('지우기 전 파일 세 개', stored().length === 3, String(stored().length))
  await room.locator('.sent.many button').first().click({ button: 'right' })
  check('사진만 있는 말풍선에는 복사가 없다', await page.getByRole('menuitem', { name: '복사' }).count() === 0)
  await page.getByRole('menuitem', { name: '삭제…' }).click()
  check('사진과 기억도 지운다고 알린다', await page.getByText('그 사진에서 생긴 기억이 삭제돼요', { exact: false }).count() === 1)
  await page.getByRole('button', { name: '삭제', exact: true }).click()
  await until('묶음이 사라진다', () => room.locator('.sent.many').count(), 0)
  await until('파일 하나만 남는다', async () => stored().length, 1)

  // 8. 보내지 못하면 사진을 든 채 실패를 보이고, 다시 보내면 한 번만 저장한다.
  await app.evaluate(({ ipcMain }) => {
    globalThis.realSend = ipcMain._invokeHandlers.get('conv:send')
    ipcMain.removeHandler('conv:send')
    ipcMain.handle('conv:send', () => ({ ok: false,
      error: { code: 'engine_unavailable', retryable: true, userMessage: '시험', action: 'retry' } }))
  })
  await chooser.setInputFiles([png])
  await until('사진 한 장 준비', () => staged.count(), 1)
  await room.getByRole('button', { name: '전송' }).click()
  await until('전송 실패와 사진', () => room.locator('.line.you:has(.failed) .sent img').count(), 1)
  await shot('5-failed')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('conv:send')
    ipcMain.handle('conv:send', globalThis.realSend)
  })
  await room.getByRole('button', { name: '다시 전송' }).click()
  await until('다시 보내면 말풍선이 된다', () => room.locator('.line.you:has(.failed)').count(), 0)
  await until('저장한 파일은 하나 늘어난다', async () => stored().length, 2)

  // 9. 새 말의 실제 높이가 정해진 뒤에도 끝을 보여 준다. 조금이라도 위로 밀면 끌어내리지 않는다.
  const gap = () => room.locator('.messages').evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))
  for (const text of ['끝 확인 하나', '끝 확인 둘', '끝 확인 셋']) {
    await input.fill(text)
    await input.press('Enter')
    await room.locator('.line.seoha .bubble:not(.typing)', { hasText: text }).waitFor({ timeout: 30_000 })
    await sleep(1200)
    check(`${text}: 마지막 말이 가려지지 않는다`, await gap() <= 1, `${await gap()}px`)
  }
  await room.locator('.messages').hover()
  await page.mouse.wheel(0, -50)
  await sleep(1200)
  const lifted = await gap()
  check('위로 조금 밀면 그 자리에 둔다', lifted > 20 && lifted <= 60, `${lifted}px`)

  // 10. 연결한 AI가 없으면 단추가 이유를 말하고 고르지 않는다.
  await app.close()
  app = await launch('none')
  page = await mainPage()
  const attach = page.locator('.room[data-active="true"] .attach')
  await until('AI가 없으면 꺼진 단추', () => attach.getAttribute('aria-disabled'), 'true')
  await attach.click({ force: true }) // Playwright는 aria-disabled를 못 누르는 것으로 본다
  await until('이유를 보인다', () => page.locator('.room[data-active="true"] .pasted [role="status"]').textContent(),
    'AI를 연결하면 사진을 보낼 수 있어요.')
  await until('지난 사진은 그대로 보인다', () => page.locator('.room[data-active="true"] .sent img').first()
    .evaluate((img) => img.naturalWidth > 0), true)
  await shot('6-no-ai')
} catch (error) {
  check('끝까지 진행', false, error.message.split('\n')[0])
} finally {
  await app.close().catch(() => {})
}
const failed = checks.filter((entry) => !entry.ok)
writeFileSync(join(out, 'result.json'), JSON.stringify({ passed: checks.length - failed.length, failed: failed.length, checks }, null, 2))
console.log(`${checks.length - failed.length}/${checks.length}`)
process.exit(failed.length ? 1 : 0)

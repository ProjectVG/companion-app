// 프로필 이미지 E2E(docs/desktop/design/portraits.md). 첫 설정에서 시작해 생성·선택·자르기·제거·삭제를 화면으로 본다.
//   npm run build && node e2e/portraits.e2e.mjs --out <폴더> [--display secondary|hidden]
// - OpenAI는 부르지 않는다. 시험 화면에서는 main이 밖으로 나가지 않고, globalThis.__imageFetch의 가짜 응답만 쓴다.
// - 그림은 코드로 칠한 도형이다. 데이터는 --out/data에만 쓴다. 입력은 Playwright(CDP)만 쓴다.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { _electron } from 'playwright-core'
import electron from 'electron'

const { values } = parseArgs({ options: { out: { type: 'string' }, display: { type: 'string' } } })
const display = values.display ?? 'hidden'
if (display !== 'secondary' && display !== 'hidden') throw new Error('--display는 secondary 또는 hidden')
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const out = resolve(values.out ?? 'e2e-out/portraits')
const data = join(out, 'data')
const files = join(out, 'files')
rmSync(data, { recursive: true, force: true })
mkdirSync(data, { recursive: true })
mkdirSync(files, { recursive: true })
writeFileSync(join(data, 'app-settings.json'), JSON.stringify({ doNotDisturb: true }))
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const checks = []
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail }); if (!ok) console.log(`FAIL ${name} ${detail}`) }
const until = async (name, read, want = true) => {
  let got
  for (let i = 0; i < 150; i += 1) {
    got = await read().catch((error) => error.message)
    if (got === want) break
    await sleep(100)
  }
  check(name, got === want, `got ${JSON.stringify(got)}`)
}

const KEY = 'sk-e2e-not-a-real-key'
let app
let page

async function launch() {
  app = await _electron.launch({
    executablePath: electron,
    args: [root, '--mute-audio'],
    cwd: root,
    env: { ...process.env, COMPANION_USER_DATA: data, COMPANION_RESPONDER: 'echo', COMPANION_VOICE_ENGINE: 'fake',
      COMPANION_PACK_DIR: '', COMPANION_TEST_DISPLAY: display },
  })
  // 가짜 응답: 부를 때마다 다른 색의 도형. __imageReply를 주면 그 상태와 오류를 돌려준다.
  await app.evaluate(({ nativeImage }) => {
    globalThis.__images = []
    globalThis.__imageReply = null
    globalThis.__imageFetch = async (url, init) => {
      globalThis.__images.push({ url, body: JSON.parse(init.body) })
      const reply = globalThis.__imageReply
      if (reply === 'offline') throw new TypeError('fetch failed')
      if (reply) return new Response(JSON.stringify({ error: reply.error }), { status: reply.status })
      const size = 256
      const bitmap = Buffer.alloc(size * size * 4, 255)
      const hue = globalThis.__images.length * 70
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          if ((x - 128) ** 2 + (y - 120) ** 2 < 80 ** 2) bitmap.set([hue % 256, 160, (255 - hue) & 255, 255], (y * size + x) * 4)
        }
      }
      const png = nativeImage.createFromBitmap(bitmap, { width: size, height: size }).toPNG()
      return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }],
        usage: { input_tokens: 200, output_tokens: 439, input_tokens_details: { text_tokens: 200, image_tokens: 0 } } }))
    }
  })
  page = undefined
  for (let i = 0; i < 300 && !page; i += 1) {
    page = app.windows().find((candidate) => candidate.url().includes('/app/index.html'))
    if (!page) await sleep(100)
  }
  page.on('pageerror', (error) => check(`화면 오류 없음: ${error.message}`, false))
  page.on('console', (message) => { if (/Content Security Policy/.test(message.text())) check(`CSP 위반 없음: ${message.text()}`, false) })
}

const calls = () => app.evaluate(() => globalThis.__images)
const count = async () => (await calls()).length
const reply = (value) => app.evaluate((_, next) => { globalThis.__imageReply = next }, value)
const shot = async (name, kind = 'app') => {
  const target = app.windows().find((candidate) => candidate.url().includes(`/${kind}/`))
  // 숨긴 창은 그릴 일이 없으면 이전 프레임을 돌려주므로 두 프레임을 기다린 뒤 두 번 찍는다.
  await target?.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  await sleep(150)
  const base64 = await app.evaluate(async ({ BrowserWindow }, url) => {
    const window = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().includes(url))
    if (!window) return ''
    await window.webContents.capturePage()
    return (await window.webContents.capturePage()).toPNG().toString('base64')
  }, `/${kind}/`)
  if (base64) writeFileSync(join(out, `${name}.png`), Buffer.from(base64, 'base64'))
}
const go = (label) => page.locator('.rail .nav', { hasText: label }).first().click()
const friend = (id) => page.locator(`[data-friend="c:${id}"]`)
const openProfile = async (id) => { await go('친구'); await friend(id).click() }
const profileImage = () => page.locator('.profile .person img')
/** 프로필 사진의 주소와 실제 크기. 없으면 첫 글자. */
const face = async () => (await profileImage().count())
  ? profileImage().evaluate((img) => (img.complete ? `${new URL(img.src).host}:${img.naturalWidth}x${img.naturalHeight}` : 'loading'))
  : 'letter'
const row = (name) => page.locator('.profile .srow', { has: page.locator('.srow-name', { hasText: name }) })
const alert = () => page.locator('.profile [role="alert"]').first().textContent({ timeout: 500 })
const photoFile = (id) => join(data, 'engine', 'characters', id, 'photo.jpg')

/** 파일 창 대신 정한 파일을 돌려준다. */
const choose = (path) => app.evaluate(({ dialog }, file) => {
  dialog.showOpenDialog = async () => ({ canceled: !file, filePaths: file ? [file] : [] })
}, path)

try {
  await launch()

  // 1. 첫 설정: 요금 안내, 키 입력, 완료하면 첫 친구의 이미지를 한 번 만든다.
  await page.getByRole('button', { name: '시작하기' }).click()
  check('첫 설정의 키 자리에 요금 안내', await page.getByText('프로필 이미지 생성에 OpenAI 요금이 청구돼요').count())
  await page.getByLabel('API 키').fill(KEY)
  await page.getByRole('button', { name: '저장', exact: true }).click()
  await page.getByText('저장했어요.').waitFor()
  await shot('1-onboarding-key')
  await page.getByRole('button', { name: '다음' }).click()
  await page.getByRole('button', { name: '다음' }).click()
  check('첫 설정 중에는 만들지 않음', (await count()) === 0)
  await page.getByRole('button', { name: '완료' }).click({ timeout: 90_000 })
  await page.locator('.app[data-connected="true"]').waitFor({ timeout: 60_000 })
  await until('첫 설정을 마치면 한 번 만든다', count, 1)
  await until('첫 친구의 이미지 파일', async () => existsSync(photoFile('liria')))
  const first = (await calls())[0]
  check('정한 모델, 품질, 크기', first.body.model === 'gpt-image-2.5-flare' && first.body.quality === 'medium' && first.body.size === '816x816', JSON.stringify(first.body))
  const appearance = JSON.parse(readFileSync(join(root, '..', 'engine', 'characters', 'liria.json'), 'utf8')).appearance
  check('캐릭터의 외모를 보낸다', first.body.prompt.includes(appearance))

  // 2. 친구 추가: 안내, 한 번 생성, 목록과 방에 보인다. 대화 글은 보내지 않는다.
  const input = page.locator('.room[data-active="true"] textarea')
  await input.fill('대화표식 안녕')
  await input.press('Enter')
  await page.getByText('대화표식 안녕').first().waitFor()
  await go('친구')
  await until('친구 추가 자리에 요금 안내', () => page.getByText('프로필 이미지 생성에 OpenAI 요금이 청구돼요').count(), 1)
  await page.getByRole('button', { name: '지우 추가' }).click()
  await until('친구를 추가하면 한 번 만든다', count, 2)
  const second = (await calls())[1]
  check('대화와 사용자 글을 보내지 않음', !/대화표식/.test(JSON.stringify(second.body)) && !JSON.stringify(second.body).includes(KEY))
  await go('친구')
  await until('친구 목록에 지우의 이미지', () => friend('jiwoo').locator('img').evaluate((img) => `${img.src.split('?')[0]} ${img.naturalWidth}`),
    'pack://face/jiwoo 512')
  const sources = await page.locator('[data-friend] img').evaluateAll((images) => images.map((img) => img.src.split('?')[0]))
  check('방마다 자기 이미지', sources.join() === 'pack://face/liria,pack://face/jiwoo', sources.join())
  await shot('2-friends')
  await go('채팅')
  await friend('liria').count()
  await page.locator('.listpane').getByText('리리아').first().click()
  await until('방 머리의 이미지', () => page.locator('.room[data-active="true"] .room-head img').count(), 1)
  check('말풍선의 이미지', await page.locator('.room[data-active="true"] .face img').count())
  await shot('3-chat')

  // 설정의 사용량: 지금까지 두 장. 글 입력 200 × $5 + 출력 439 × $30 (100만당), 두 장.
  await go('설정')
  await page.locator('[data-page="ai"]').click()
  await until('이번 달 이미지와 어림 요금', () => page.locator('[data-usage="images"]').textContent(), '2장 · 약 $0.028 (38원)')
  await shot('3b-usage')

  // 3. 다시 켜도 되풀이하지 않는다.
  await app.close()
  await launch()
  await page.locator('.app[data-connected="true"]').waitFor({ timeout: 60_000 })
  await openProfile('jiwoo')
  await until('다시 켜도 이미지가 남는다', face, 'face:512x512')
  await sleep(1500)
  check('다시 켜도 만들지 않는다', (await count()) === 0)

  // 4. 프로필: 제거, 다시 생성, 오류마다 안내. 실패해도 지금 이미지를 지킨다.
  await shot('4-profile')
  await page.getByRole('button', { name: '이미지 제거' }).click()
  await until('제거하면 첫 글자', face, 'letter')
  check('이미지 파일도 지운다', !existsSync(photoFile('jiwoo')))
  await page.getByRole('button', { name: 'AI로 생성' }).click()
  await until('AI로 생성', face, 'face:512x512')
  const baseFile = join(data, 'engine', 'characters', 'jiwoo', 'images', 'face.jpg')
  check('AI로 만든 것은 기준 얼굴로도 저장', readFileSync(baseFile).equals(readFileSync(photoFile('jiwoo'))))
  for (const [name, value, text] of [
    ['키 오류', { status: 401, error: {} }, 'API 키가 올바르지 않아요'],
    ['조직 인증', { status: 403, error: { message: 'Your organization must be verified' } }, 'OpenAI 조직 인증이 필요해요'],
    ['한도 초과', { status: 429, error: { type: 'insufficient_quota' } }, '잔액이나 사용 한도'],
    ['안전 거부', { status: 400, error: { code: 'moderation_blocked' } }, '안전 기준'],
    ['연결 끊김', 'offline', '인터넷에 연결할 수 없어요'],
  ]) {
    await reply(value)
    await page.getByRole('button', { name: '다시 생성' }).click()
    await until(`${name} 안내`, async () => (await alert()).includes(text))
  }
  check('실패해도 지금 이미지를 지킨다', (await face()) === 'face:512x512')
  await shot('5-profile-error')
  await reply(null)

  // 5. 직접 선택: 잘못된 파일은 거절하고, 고른 것은 잘라 저장한다.
  const big = join(files, 'big.png')
  writeFileSync(big, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(10 * 1024 * 1024)]))
  const svg = join(files, 'vector.png')
  writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')
  const broken = join(files, 'broken.png')
  writeFileSync(broken, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]))
  for (const [name, path, text] of [['큰 파일', big, '10MB 이하'], ['SVG', svg, 'PNG, JPEG, WebP'], ['깨진 파일', broken, '열지 못했어요']]) {
    await choose(path)
    await page.getByRole('button', { name: '이미지 선택' }).click()
    await until(`${name} 거절`, async () => (await alert()).includes(text))
  }
  // 가로로 긴 그림: 왼쪽은 빨강, 오른쪽은 파랑.
  const wide = join(files, 'wide.png')
  const png = await app.evaluate(({ nativeImage }) => {
    const bitmap = Buffer.alloc(400 * 200 * 4)
    for (let y = 0; y < 200; y += 1) for (let x = 0; x < 400; x += 1) bitmap.set(x < 200 ? [0, 0, 255, 255] : [255, 0, 0, 255], (y * 400 + x) * 4)
    return nativeImage.createFromBitmap(bitmap, { width: 400, height: 200 }).toPNG().toString('base64')
  })
  writeFileSync(wide, Buffer.from(png, 'base64'))
  await choose(wide)
  const before = readFileSync(photoFile('jiwoo'))
  const base = readFileSync(baseFile)
  await page.getByRole('button', { name: '이미지 선택' }).click()
  await page.locator('dialog .crop').waitFor()
  await shot('6-crop')
  await page.getByRole('button', { name: '취소' }).click()
  check('취소하면 그대로', readFileSync(photoFile('jiwoo')).equals(before))
  await page.getByRole('button', { name: '이미지 선택' }).click()
  await page.locator('dialog .crop').focus()
  for (let i = 0; i < 40; i += 1) await page.keyboard.press('ArrowRight')
  await page.locator('dialog input[type="range"]').fill('2')
  await page.getByRole('button', { name: '저장', exact: true }).click()
  await until('고른 이미지를 저장', async () => !readFileSync(photoFile('jiwoo')).equals(before))
  const pixel = await app.evaluate(({ nativeImage }, path) => {
    const image = nativeImage.createFromPath(path)
    const bitmap = image.toBitmap()
    const { width, height } = image.getSize()
    const at = ((height / 2) * width + width / 2) * 4
    return { width, height, blue: bitmap[at], red: bitmap[at + 2] }
  }, photoFile('jiwoo'))
  check('정사각 512로 자른 자리(오른쪽 파랑)', pixel.width === 512 && pixel.height === 512 && pixel.blue > 200 && pixel.red < 60,
    JSON.stringify(pixel))
  check('저장 파일은 JPEG이고 메타데이터가 없다', readFileSync(photoFile('jiwoo')).subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
    && !readFileSync(photoFile('jiwoo')).includes(Buffer.from('Exif')))

  check('파일을 골라도 기준 얼굴은 남는다', readFileSync(baseFile).equals(base))

  // 6. 대화 초기화는 이미지를 남기고, 친구 삭제는 함께 지운다.
  await page.getByRole('button', { name: '대화 초기화' }).click()
  await page.locator('dialog').getByRole('button', { name: '초기화' }).click()
  await page.getByText('초기화했어요.').waitFor()
  check('대화 초기화 뒤에도 이미지', existsSync(photoFile('jiwoo')) && existsSync(baseFile) && (await face()) === 'face:512x512')
  await page.getByRole('button', { name: '친구 삭제' }).click()
  await page.locator('dialog').getByRole('button', { name: '삭제' }).click()
  await until('친구 삭제로 폴더까지 지운다', async () => existsSync(join(data, 'engine', 'characters', 'jiwoo')), false)

  // 7. 만드는 중에 친구를 지운다.
  await app.evaluate(() => {
    const answer = globalThis.__imageFetch
    globalThis.__imageFetch = (url, init) => new Promise((done) => { globalThis.__release = () => done(answer(url, init)) })
  })
  await page.getByRole('button', { name: '지우 추가' }).click()
  await until('만드는 중', () => app.evaluate(() => !!globalThis.__release))
  await openProfile('jiwoo')
  await until('만드는 동안은 첫 글자', face, 'letter')
  check('만드는 동안 안내', await row('AI 생성').getByText('만드는 중이에요').count())
  await page.getByRole('button', { name: '친구 삭제' }).click()
  await page.locator('dialog').getByRole('button', { name: '삭제' }).click()
  await until('만드는 중에 삭제', async () => existsSync(join(data, 'engine', 'characters', 'jiwoo')), false)
  await app.evaluate(() => { globalThis.__release() })
  await sleep(500)
  check('늦게 온 결과가 폴더를 만들지 않는다', !existsSync(join(data, 'engine', 'characters', 'jiwoo')))

  // 8. 자동 생성을 끄면 만들지 않는다.
  await app.close()
  await launch()
  await page.locator('.app[data-connected="true"]').waitFor({ timeout: 60_000 })
  await go('설정')
  await page.locator('[data-page="ai"]').click()
  const auto = page.getByRole('switch', { name: '자동 생성' })
  check('기본은 켬', (await auto.getAttribute('aria-checked')) === 'true')
  await shot('7-settings-ai')
  await auto.click()
  await until('끔', () => auto.getAttribute('aria-checked'), 'false')
  await go('친구')
  check('끄면 요금 안내를 감춘다', (await page.getByText('프로필 이미지 생성에 OpenAI 요금이 청구돼요').count()) === 0)
  await page.getByRole('button', { name: '지우 추가' }).click()
  await page.locator('.room[data-active="true"] .room-head').waitFor()
  await sleep(1500)
  check('끄면 만들지 않는다', (await count()) === 0)

  // 9. 통화 창과 통화 목록에도 같은 이미지.
  await openProfile('liria')
  await page.evaluate(() => window.companion.study.request({ op: 'app.update', changes: { voiceEnabled: true } }))
  await app.evaluate(({ app: a }) => a.emit('browser-window-focus'))
  await openProfile('liria')
  // 창이 안 열리면 왜인지 알 수 있게 누른 순간의 상태를 남긴다(대화 글은 남기지 않는다).
  const phone = () => page.evaluate(async () => {
    const { state } = (await window.companion.state.snapshot()).data
    return { phase: state.call.phase, blocked: state.call.blocked }
  })
  const atClick = await phone()
  const clicked = Date.now()
  await page.getByRole('button', { name: '음성 통화' }).click()
  let call
  for (let i = 0; i < 100 && !call; i += 1) { call = app.windows().find((w) => w.url().includes('/call/')); await sleep(100) }
  console.log('call-diagnostics', JSON.stringify({ atClick, after: await phone(), waitedMs: Date.now() - clicked,
    windows: app.windows().map((w) => new URL(w.url()).pathname.split('/').slice(-2).join('/')),
    notice: (await page.getByTestId('dial-problem').count()) ? await page.getByTestId('dial-problem').first().textContent() : '' }))
  if (call) {
    await until('통화 창의 이미지', () => call.locator('.face img.photo').count(), 1)
    await shot('8-call', 'call')
    await call.getByRole('button', { name: '통화 종료' }).click()
    await sleep(800)
    await go('통화')
    await until('통화 목록의 이미지', () => page.locator('.screen .avatar img').count().then((n) => n > 0))
    await shot('9-calls')
  } else check('통화 창이 열림', false)

  // 10. 로그에는 키, 지시문, 이미지가 없다.
  const logs = join(data, 'logs')
  const text = existsSync(logs) ? readdirSync(logs).map((name) => readFileSync(join(logs, name), 'utf8')).join('\n') : ''
  check('로그에 키·지시문·이미지 없음', text.length > 0 && !/sk-e2e|profile picture|b64_json|은빛/.test(text))
  check('로그에 토큰 수', /image\.usage/.test(text))
} catch (error) {
  check('시험이 끝까지 돈다', false, error.stack)
  await shot('failed').catch(() => {})
} finally {
  await app?.close().catch(() => {})
}

writeFileSync(join(out, 'result.json'), JSON.stringify(checks, null, 2))
const failed = checks.filter((item) => !item.ok)
console.log(`${checks.length - failed.length}/${checks.length} 통과`)
process.exit(failed.length ? 1 : 0)

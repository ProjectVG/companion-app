// 메신저·통화·피드·서재 화면 E2E(제품 품질 기준 M1~M8). 앱을 한 번 띄워 모든 화면을 변형(밝음·어두움·배율·폭·움직임 줄이기)별로 캡처한다.
//   npm run build && node e2e/messenger.e2e.mjs --out <폴더> [--pack <팩>] [--display secondary|hidden] [--part chat|settings|layout]
// --part는 CI가 동시에 돌리려고 나눈 것이다. 없으면 전부 차례로 돈다. settings와 layout은 앞 화면이 남기던 상태를
// 스스로 만든다. 구간별 시간은 --out/timings.json에 남는다.
// 화면 규칙(소유자 지시): 기본은 secondary(보조 디스플레이에 showInactive). 보조 화면이 세로 1080폭이라 더 넓은 캡처
// (1280·1920·150% 배율의 CSS 900px)는 --display hidden으로 숨긴 창을 capturePage로 찍는다.
// - 응답기는 echo(모델 호출 없음). 데이터는 --out/data에만 쓰고 팩은 읽기만 한다(기본: 엔진 시험 팩).
// - 사용자 화면을 가리지 않는다: COMPANION_E2E_WINDOWS로 보조 디스플레이에 포커스 없이 띄우거나, 없으면 숨기고
//   webContents.capturePage로 캡처한다. 입력은 Playwright(CDP)만 쓰고 OS 마우스·키보드는 쓰지 않는다.
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { _electron } from 'playwright-core'
import electron from 'electron'
import { keepFrames } from './frames.mjs'

const { values } = parseArgs({ options: { pack: { type: 'string' }, out: { type: 'string' }, display: { type: 'string' }, part: { type: 'string' } } })
const part = values.part ?? 'all'
if (!['all', 'chat', 'settings', 'layout'].includes(part)) throw new Error('--part는 chat, settings, layout 중 하나')
const runs = (name) => part === 'all' || part === name
const display = values.display ?? 'secondary'
if (display !== 'secondary' && display !== 'hidden') throw new Error('--display는 secondary 또는 hidden')
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const out = resolve(values.out ?? 'e2e-out')
const data = join(out, 'data')
rmSync(data, { recursive: true, force: true })
mkdirSync(data, { recursive: true })
// 설정 시험이 파일 창 대신 고른 것으로 돌려주는 폴더.
const files = join(data, 'e2e-files')
mkdirSync(files)
/** 나눠 돌 때, 앞 구간이 남기던 앱 설정. */
const left = {
  // 앱 이름이 바뀌어 있어야 '기본값 복원'을 확인할 수 있다.
  settings: { appName: '우리 집' },
  // 설정을 다 바꾼 뒤의 상태. 긴 경로가 음성 설정에 보여야 넘침 확인이 뜻이 있다.
  layout: { theme: 'system', model: 'e2e-model', voicePython: `${files}\\python.exe`, voiceExtraPath: files, voiceModelDir: files,
    voiceSpeaker: 'tester', sttEngine: 'local', sttModelDir: files, sttComputeType: 'float16' },
}
writeFileSync(join(data, 'app-settings.json'), JSON.stringify({ onboarded: true, doNotDisturb: true, ...left[part] }))
const pack = resolve(values.pack ?? join(root, '..', 'engine', 'tests', 'fixtures', 'pack'))
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const log = []
const checks = []
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail }); if (!ok) console.log(`FAIL ${name} ${detail}`) }
const timings = []
const started = Date.now()
let marked = started
/** 직전 표시부터 여기까지 걸린 시간을 남긴다. */
const mark = (name) => {
  const seconds = Math.round((Date.now() - marked) / 100) / 10
  marked = Date.now()
  timings.push({ name, seconds })
  console.log(`시간 ${name}: ${seconds}초`)
}

// 앞부분은 감춘 기능(피드 등)까지 켜고 보고, 마지막에 기본값(대화만)으로 다시 켜서 본다.
const launch = (features) => _electron.launch({
  executablePath: electron,
  args: [root, '--mute-audio'],
  cwd: root,
  env: { ...process.env, COMPANION_FEATURES: features, COMPANION_USER_DATA: data, COMPANION_RESPONDER: 'echo', COMPANION_VOICE_ENGINE: 'fake',
    COMPANION_PACK_DIR: pack, COMPANION_TEST_DISPLAY: display },
})
// 설정·창 크기만 볼 때는 원래 그 시험이 돌던 기본값(대화만)으로 켠다.
let app = await launch(part === 'all' || part === 'chat' ? 'all' : '')

async function mainPage() {
  let found
  for (let i = 0; i < 300 && !found; i += 1) {
    found = app.windows().find((candidate) => candidate.url().includes('/app/index.html'))
    if (!found) await sleep(100)
  }
  found.on('console', (m) => log.push(`${m.type()} ${m.text()}`))
  found.on('pageerror', (e) => log.push(`pageerror ${e.message}`))
  await guardPrimary()
  await keepFrames(app)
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
  mark('앱 띄우기')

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
  /** 설정의 분류를 고른다. */
  const category = (id) => page.locator(`[data-page="${id}"]`).click()
  /** 가로로 넘치거나 겹쳐 무너졌는지 본다. */
  const fits = async (tag) => {
    const info = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth,
      rail: document.querySelector('.rail')?.getBoundingClientRect().width }))
    check(`${tag}: 가로 넘침 없음`, info.sw <= info.iw, JSON.stringify(info))
  }

  /** 옮김 표(ui-quality.md 3.4)의 모든 항목을 화면에서 바꾸고, 저장된 값으로 확인한다. 파일 창과 바깥 열기는 가짜로 바꾼다. */
  const settingsWork = async () => {
    await app.evaluate(({ dialog, shell }, dir) => {
      globalThis.opened = []
      globalThis.saves = 0
      dialog.showOpenDialog = async (...args) => ({ canceled: false, filePaths: [args.at(-1).properties[0] === 'openFile' ? `${dir}\\python.exe` : dir] })
      dialog.showSaveDialog = async (...args) => {
        globalThis.saves += 1
        return { canceled: false, filePath: `${dir}\\${args.at(-1).defaultPath.split(/[\\\\/]/).at(-1)}` }
      }
      shell.openPath = async (path) => { globalThis.opened.push(path); return '' }
      shell.openExternal = async (url) => { globalThis.opened.push(url) }
    }, files)
    const opened = () => app.evaluate(() => globalThis.opened.at(-1) ?? '')
    const saved = async () => (await page.evaluate(() => window.companion.state.snapshot())).data.state
    const engine = async () => (await page.evaluate(() => window.companion.study.request({ op: 'engine.settings', roomId: 'c:liria' }))).data
    const works = async (name, act, read, want) => {
      await act()
      let got
      for (let i = 0; i < 40; i += 1) { got = await read(); if (got === want) break; await sleep(100) }
      check(`설정이 저장된다: ${name}`, got === want, `${JSON.stringify(got)} (기대 ${JSON.stringify(want)})`)
    }
    const flip = (name) => () => page.getByRole('switch', { name, exact: true }).click()
    const press = (name) => () => page.getByRole('button', { name, exact: true }).click()
    const write = (name, value) => async () => { const input = page.getByLabel(name, { exact: true }); await input.fill(value); await input.press('Enter') }
    const slide = (name, key) => async () => { await page.getByRole('slider', { name }).focus(); await page.keyboard.press(key) }

    await category('general')
    await works('테마', () => page.getByRole('radio', { name: '라이트' }).click(), async () => (await saved()).app.theme, 'light')
    await works('테마를 화살표로', async () => { await sleep(200); await page.keyboard.press('ArrowLeft') }, async () => (await saved()).app.theme, 'system')
    await works('앱 이름 기본값 복원', press('앱 이름 기본값 복원'), async () => (await saved()).app.appName, 'MIYOU')
    // 시험은 COMPANION_PACK_DIR로 팩을 정하므로 고른 폴더는 설정 파일로 확인한다.
    const file = (key) => async () => JSON.parse(readFileSync(join(data, 'app-settings.json'), 'utf8'))[key]
    // 팩을 바꾸면 앱이 엔진을 다시 띄운다. 그 사이의 설정 요청은 실패하므로 다시 연결될 때까지 기다린다.
    const restarted = async () => {
      await page.locator('.app[data-connected="false"]').waitFor({ timeout: 10_000 }).catch(() => {})
      await page.locator('.app[data-connected="true"]').waitFor({ timeout: 60_000 })
    }
    await works('팩 폴더 고르기', press('캐릭터 팩 선택'), file('packDir'), files)
    await restarted()
    await works('팩 빼기', press('캐릭터 팩 제거'), file('packDir'), null)
    await restarted()

    await category('notify')
    const dnd = (await saved()).app.doNotDisturb
    await works('방해 금지 끄기', flip('방해 금지'), async () => (await saved()).app.doNotDisturb, !dnd)
    check('바꾼 줄에 저장됨이 보인다', await page.locator('.saved', { hasText: '저장됨' }).waitFor({ timeout: 1500 }).then(() => true, () => false))
    await works('방해 금지 다시', flip('방해 금지'), async () => (await saved()).app.doNotDisturb, dnd)
    const preview = (await saved()).app.notificationPreview
    await works('알림에 메시지 미리보기', flip('알림에 메시지 미리보기'), async () => (await saved()).app.notificationPreview, !preview)
    const ring = (await saved()).call.prefs.ringSound
    await works('전화 벨소리', flip('전화 벨소리'), async () => (await saved()).call.prefs.ringSound, !ring)
    await works('선톡 제한 시간 시작', write('선톡 제한 시간 시작', '22:30'), async () => (await engine()).proactive.quiet_start, '22:30')
    await works('선톡 제한 시간 종료', write('선톡 제한 시간 종료', '07:15'), async () => (await engine()).proactive.quiet_end, '07:15')

    await category('voice')
    const voice = (await saved()).app.voiceEnabled
    await works('음성 사용', flip('음성 사용'), async () => (await saved()).app.voiceEnabled, !voice)
    await works('목소리 되돌리기', flip('음성 사용'), async () => (await saved()).app.voiceEnabled, voice)
    const { volume, speed } = (await saved()).overlay
    await works('음량', slide('음량', volume > 0.5 ? 'ArrowLeft' : 'ArrowRight'), async () => (await saved()).overlay.volume !== volume, true)
    await works('말 속도', slide('말하기 속도', 'ArrowRight'), async () => (await saved()).overlay.speed !== speed, true)
    await works('듣기 방식', () => page.getByLabel('음성 인식', { exact: true }).selectOption('local'), async () => (await saved()).app.sttEngine, 'local')
    await works('듣기 모델이 없으면 고급이 펼쳐진다', async () => {}, () => page.getByRole('button', { name: /음성 실행 환경/ }).getAttribute('aria-expanded'), 'true')
    await works('파이썬', press('Python 경로 선택'), async () => (await saved()).app.voicePython, `${files}\\python.exe`)
    await works('추가 코드 폴더', press('추가 모듈 폴더 선택'), async () => (await saved()).app.voiceExtraPath, files)
    await works('모델 폴더', press('모델 폴더 선택'), async () => (await saved()).app.voiceModelDir, files)
    await works('화자 이름', write('화자', 'tester'), async () => (await saved()).app.voiceSpeaker, 'tester')
    await works('듣기 계산 방식', () => page.getByLabel('연산 정밀도').selectOption('float16'), async () => (await saved()).app.sttComputeType, 'float16')
    await works('듣기 모델 폴더', press('음성 인식 모델 폴더 선택'), async () => (await saved()).app.sttModelDir, files)

    await category('ai')
    await works('일일 AI 요청 한도', write('일일 AI 요청 한도', '321'), async () => (await engine()).usage.daily_call_limit, 321)
    // 범위를 벗어난 값은 저장하지 않고 이유를 보인 뒤 되돌린다.
    await write('일일 AI 요청 한도', '999999')(); await sleep(400)
    check('잘못된 상한은 저장하지 않는다', (await engine()).usage.daily_call_limit === 321
      && await page.getByLabel('일일 AI 요청 한도', { exact: true }).inputValue() === '321')
    await works('기억 검색 모델 상태', async () => {}, () => page.getByTestId('models').count(), 1)
    // 모델에 묻는 호출은 막아 두고(실제 API를 부르지 않는다) 버튼이 결과를 보이는지만 본다.
    await app.evaluate(() => {
      const real = globalThis.fetch
      globalThis.asked = 0
      globalThis.fetch = (url, init) => {
        if (new URL(String(url)).hostname !== 'api.openai.com') return real(url, init) // 엔진과의 통신은 그대로 둔다.
        globalThis.asked += 1
        return Promise.resolve(new Response('{}', { status: 401 }))
      }
    })
    await works('API 키 저장', async () => { await page.getByLabel('API 키', { exact: true }).fill('sk-e2e-not-a-real-key'); await press('저장')() },
      async () => (await saved()).app.hasKey, true)
    await works('연결 확인', press('연결 테스트'), () => page.getByText('API 키가 올바르지 않아요').count(), 1)
    check('연결 확인은 가짜로 바꾼 곳에만 물었다', await app.evaluate(() => globalThis.asked) === 1)
    await works('모델 ID 저장', async () => { await page.getByLabel('모델 ID', { exact: true }).fill('e2e-model'); await press('저장')() },
      async () => (await saved()).app.model, 'e2e-model')
    await works('키 지우기', press('API 키 삭제'), async () => (await saved()).app.hasKey, false)
    await page.locator('.app[data-connected="true"]').waitFor({ timeout: 60_000 })

    await category('data')
    // 압축은 느린 PC에서 몇 초 걸린다. 화면이 끝났다고 하거나 이유를 보일 때까지 기다린 뒤 파일을 본다.
    const exports = async (name, pattern) => {
      const row = page.locator('.srow', { has: page.getByRole('button', { name, exact: true }) })
      const asked = await app.evaluate(() => globalThis.saves)
      const from = Date.now()
      await press(name)()
      // 진행이 보이는 동안 한 번 더 눌러 본다. 데이터 내보내기는 금방 끝나서 보이지 않을 수 있다.
      const busy = await row.getByText('내보내는 중…').waitFor({ timeout: 1000 }).then(() => true, () => false)
      if (busy) await row.getByRole('button').evaluate((button) => { if (button.getAttribute('aria-disabled') === 'true') button.click() })
      await row.getByText('내보냈어요.').or(row.getByRole('alert')).waitFor({ timeout: 30_000 }).catch(() => {})
      const shown = await row.innerText()
      const saves = await app.evaluate(() => globalThis.saves) - asked
      const file = readdirSync(files).find((entry) => pattern.test(entry))
      check(`파일로 저장된다: ${name}`, shown.includes('내보냈어요.') && !!file && statSync(join(files, file)).size > 0,
        JSON.stringify({ ms: Date.now() - from, file: file ?? null, shown }))
      check(`내보내는 동안 다시 눌리지 않는다: ${name}`, saves === 1, `저장 창 ${saves}번`)
      return busy
    }
    await exports('데이터 내보내기', /^companion-data-.*json$/)
    check('진단 정보를 압축하는 동안 진행이 보인다', await exports('진단 정보 내보내기', /^companion-diagnostics-.*zip$/))
    // 저장하지 못하는 곳이면 됐다고 하지 않고 이유를 보인다.
    await app.evaluate(({ dialog }, dir) => {
      const real = dialog.showSaveDialog
      dialog.showSaveDialog = async () => { dialog.showSaveDialog = real; return { canceled: false, filePath: `${dir}\\none\\x.zip` } }
    }, files)
    await press('진단 정보 내보내기')()
    check('내보내지 못하면 이유가 보인다', await page.getByRole('alert').filter({ hasText: '진단 정보를 내보내지 못했어요' })
      .waitFor({ timeout: 30_000 }).then(() => true, () => false))
    await works('데이터 폴더 열기', press('데이터 폴더 열기'), opened, data)
    await press('모든 데이터 삭제')()
    const wipe = page.locator('dialog').getByRole('button', { name: '삭제', exact: true })
    check('모두 지우기는 문구를 넣기 전에 눌리지 않는다', await wipe.isDisabled())
    check('위험한 확인 창은 취소에 초점을 둔다', await page.evaluate(() => document.activeElement?.textContent.trim()) === '취소')
    await page.getByLabel(/확인하려면/).fill('모든 데이터 삭제')
    check('문구를 넣으면 눌린다', await wipe.isEnabled() && await page.getByLabel('API 키도 삭제하고 첫 설정부터 다시 시작').count() === 1)
    await page.keyboard.press('Escape')

    await category('info')
    await works('새 버전 확인', press('업데이트 확인'), async () => (await opened()).startsWith('https://github.com/'), true)
    await press('오픈소스 및 글꼴 라이선스')()
    check('버전, AI 안내, 라이선스가 있다', await page.getByText(/^버전 /).count() > 0 && await page.getByText('AI가 생성해요').count() === 1
      && await page.getByText('Pretendard 글꼴').isVisible())
  }

  /** 창 크기마다 넘침, 이름표, 키보드를 본다. */
  const layoutHolds = async () => {
    /** 보이는 요소가 창이나 자기 칸을 옆으로 넘는지. 옆으로 미는 탭과 말줄임은 뺀다. */
    const spills = () => page.evaluate(() => [...document.querySelectorAll('.app *')].filter((el) => {
      const box = el.getBoundingClientRect()
      return box.width > 0 && el.checkVisibility({ visibilityProperty: true }) && box.right > innerWidth + 1 && !el.closest('.tabbar, .visually-hidden')
    }).map((el) => el.className || el.tagName).slice(0, 5))
    const nameless = () => page.evaluate(() => [...document.querySelectorAll('button, input, select, textarea, [role=switch]')].filter((el) =>
      el.checkVisibility({ visibilityProperty: true }) && !(el.getAttribute('aria-label') || el.labels?.length || el.getAttribute('aria-labelledby') || el.textContent.trim()))
      .map((el) => el.outerHTML.slice(0, 80)))
    const wide = async (tag) => {
      await sleep(150)
      const info = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth])
      const over = await spills(); const bare = await nameless()
      check(`${tag}: 넘침 없음`, info[0] <= info[1] && over.length === 0, JSON.stringify([info, over]))
      check(`${tag}: 이름 없는 컨트롤 없음`, bare.length === 0, bare.join(' '))
    }
    for (const [name, w, h, zoom] of [['1100', 1100, 728, 1], ['720', 720, 700, 1], ['719', 719, 700, 1], ['420', 420, 760, 1], ['200%', 1440, 900, 2]]) {
      await setView(w, h, zoom); await sleep(300)
      const narrow = w / zoom < 720
      const back = async () => { const button = page.locator('.detail button[aria-label="뒤로"]:visible'); if (await button.count()) await button.first().click() }
      await go('설정')
      if (narrow) check(`${name}: 설정은 분류부터 보인다`, await page.locator('[data-page="general"]').isVisible() && !(await page.locator('.screen .detail').isVisible()))
      for (const id of ['general', 'notify', 'voice', 'ai', 'data', 'info']) {
        await category(id); await wide(`${name} 설정 ${id}`)
        if (narrow) await back()
      }
      await go('통화'); await wide(`${name} 통화`)
      await go('친구'); await back(); await back()
      await page.locator('[data-friend="c:liria"]').click(); await wide(`${name} 프로필`)
      await page.getByRole('button', { name: '기억', exact: true }).click(); await wide(`${name} 기억 서랍`); await back()
      await page.getByRole('button', { name: '대화 기록', exact: true }).click(); await wide(`${name} 기록`); await back()
      await go('채팅'); await wide(`${name} 채팅`)
    }
    // 키보드만으로: 분류를 화살표로 옮기고, 메뉴를 열고 닫으면 열었던 버튼으로 돌아온다.
    await setView(1100, 728); await go('설정')
    await page.locator('[data-page="general"]').focus()
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await sleep(150)
    check('분류를 키보드로 고른다', await page.locator('.screen .detail h1').textContent() === '알림')
    await go('채팅')
    const opener = page.locator('.stack.room[data-active="true"]').getByRole('button', { name: '채팅방 메뉴' })
    await sleep(300) // 방이 보이면 입력칸이 초점을 가져간다.
    await opener.focus(); await page.keyboard.press('Enter'); await sleep(100)
    check('메뉴를 열면 첫 항목에 초점', await page.evaluate(() => document.activeElement?.textContent.trim()) === '검색')
    await page.keyboard.press('ArrowDown')
    check('메뉴를 화살표로 옮긴다', await page.evaluate(() => document.activeElement?.textContent.trim()) === '대화 기록')
    await page.keyboard.press('Escape'); await sleep(100)
    check('메뉴를 닫으면 초점이 돌아온다', await opener.evaluate((el) => el === document.activeElement))
  }

  const title = () => app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/app/')).getTitle())
  /** 캐릭터 이름은 프로필에서, 앱 이름은 설정에서 바꾼다. */
  const openProfile = async () => {
    await go('채팅')
    await page.locator('.who .to-profile').click()
    await page.getByLabel('캐릭터 이름', { exact: true }).and(page.locator(':enabled')).waitFor({ timeout: 60_000 })
  }
  const rename = async (label, value) => {
    const field = page.getByLabel(label, { exact: true })
    await field.fill(value); await field.press('Enter')
    await sleep(700)
    return field.inputValue()
  }
  const named = async (tag) => {
    await go('채팅'); await sleep(500)
    const back = page.locator('.detail > header button[aria-label="뒤로"]')
    if (await back.count()) await back.click()
    check(`${tag}: 머리글`, await page.locator('.who h1').textContent() === '지호')
    check(`${tag}: 말풍선 영역`, await page.locator('.messages[aria-label="지호와 나눈 메시지"]').count() === 1)
    check(`${tag}: 창 제목`, await title() === '우리 집', await title())
  }
  /** 메시지를 보내고 답(echo)이 올 때까지 기다린다. */
  const say = async (text) => {
    await go('채팅')
    // 프로필을 열어 둔 채면 입력칸이 가려져 있다.
    const back = page.locator('.detail > header button[aria-label="뒤로"]')
    if (await back.count()) await back.click()
    const field = page.getByLabel('메시지 입력')
    await field.fill(text); await field.press('Enter')
    return page.locator('.line.seoha .bubble:not(.typing)', { hasText: text }).last()
      .waitFor({ timeout: 60_000 }).then(() => true, () => false)
  }

  if (runs('chat')) {
    // ---- 1. 밝은 테마 1280×800, 전체 흐름 ----
    await setView(1280, 800)
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' })
    await sleep(800)
    const presence = await page.locator('[data-testid="presence"]').textContent().catch(() => '')
    await go('통화'); await sleep(400); await shot('light', 'calls-empty')
    check('통화 빈 상태가 통화 걸기를 안내', await page.locator('[data-testid="calls-empty"] button.primary').count() === 1)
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

    await go('채팅'); await sleep(500); await shot('light', 'chat-empty')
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
    await go('설정'); await sleep(500); await shot('light', 'settings')
    await fits('밝음 1280')

    mark('1. 전체 흐름')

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
      for (const [label, name] of [['통화', 'calls'], ['피드', 'feed'], ['채팅', 'chat'], ['설정', 'settings'], ['친구', 'friends']]) {
        await go(label); await sleep(500)
        if (name === 'feed') await page.locator('.post').first().scrollIntoViewIfNeeded()
        await shot(v.dir, name)
        await fits(`${v.dir} ${name}`)
      }
      if (v.reduce) {
        await go('채팅')
        await page.locator('.chat').waitFor({ state: 'visible' })
        await box.fill('움직임 줄이기 확인'); await box.press('Enter')
        await page.waitForFunction(() => [...document.querySelectorAll('.line.you .bubble:not(.still)')].length > 0, null, { timeout: 5000 }).catch(() => {})
        // 고르기와 읽기를 한 번에 한다. 따로 하면 그 사이에 다시 그려져 떨어져 나간 말풍선을 읽는다(값이 빈 문자열).
        const names = await page.evaluate(() => [...document.querySelectorAll('.line.you .bubble:not(.still)')].map((el) => getComputedStyle(el).animationName))
        check('움직임 줄이기: 말풍선은 투명도만(fade)', names.length > 0 && names.every((n) => n === 'fade' || n === 'none'), JSON.stringify(names))
      }
    }

    mark('2. 화면 변형')

    // ---- 3. 이름 바꾸기(docs/desktop/design/names.md 7절 4번): 다시 켜지 않고 바뀌고, 다시 켜도 남는다 ----
    await setView(1280, 800)
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' })
    await openProfile()
    const refused = await rename('캐릭터 이름', '마르타')
    check('주변 사람 이름은 거부하고 되돌린다', refused !== '마르타'
      && await page.getByText('다른 등장인물이 사용 중인 이름이에요').count() === 1, refused)
    await rename('캐릭터 이름', '지호')
    await shot('light', 'profile-renamed')
    await go('설정'); await category('general')
    await rename('앱 이름', '우리 집')
    await named('바꾼 직후')
    await shot('light', 'chat-renamed')
    await app.evaluate(({ app: a }) => a.quit()).catch(() => {})
    await app.close().catch(() => {})
    app = await launch('')
    page = await mainPage()
    await named('다시 켠 뒤')
    mark('3. 이름 바꾸기')
  } else {
    // 나눠 돌 때: 원래는 앞 구간이 쌓아 둔 대화와 바꾼 이름을 짧게 만든다.
    await setView(1280, 800)
    if (part === 'layout') {
      await openProfile()
      await rename('캐릭터 이름', '지호')
    }
    check('준비: 대화가 쌓인다', await say('안녕, 오늘 뭐 했어?') && await say('첫 줄\n둘째 줄\n셋째 줄'))
    mark('상태 만들기')
  }

  if (runs('chat')) {
    // ---- 4. 기본값: 대화(메시지·음성 통화)만 보인다(docs/desktop/design/features.md) ----
    const labels = await page.locator('.rail .label').allTextContents()
    check('레일은 친구·채팅·통화·설정뿐', JSON.stringify(labels) === JSON.stringify(['친구', '채팅', '통화', '설정']), JSON.stringify(labels))
    check('머리글에 음성 통화만 있다', await page.getByRole('button', { name: '음성 통화', exact: true }).count() === 1
      && await page.getByRole('button', { name: '영상 통화' }).count() === 0)
    await shot('light', 'focus-chat')
    await page.keyboard.press('Control+3'); await sleep(300)
    check('통화 화면에 영상 통화가 없다', await page.locator('.screen .pane-head h1').textContent() === '통화'
      && await page.locator('.screen').getByText('영상 통화').count() === 0)
    await shot('light', 'focus-calls')
    await page.keyboard.press('Control+4'); await sleep(500)
    check('Ctrl+4는 설정', await page.locator('.screen .listpane h1').textContent() === '설정')
    for (const tab of ['general', 'notify', 'voice', 'ai', 'data', 'info']) {
      await category(tab); await sleep(300)
      const text = await page.locator('main').innerText()
      check(`설정 ${tab}에 감춘 기능 이름이 없다`, !/같이 있기|놀러 가기|피드|SNS|새 글을|영상 통화/.test(text))
      await shot('light', `focus-settings-${tab}`)
    }
    mark('4. 대화만 켠 화면')
  }
  if (runs('settings')) {
    await go('설정')
    await settingsWork()
    // 전부 돌 때는 아래 '대화는 그대로 된다'가 설정을 바꾼 뒤를 본다. 나눠 돌 때는 여기서 본다.
    if (part === 'settings') check('설정을 바꾼 뒤에도 대화가 된다', await say('설정을 바꾼 뒤에도 답해 줘'))
    mark('설정 동작')
  }
  if (runs('layout')) {
    await layoutHolds()
    mark('창 크기')
  }
  if (runs('chat')) {
    await setView(1280, 800)
    check('같이 있기 단축키를 잡지 않는다', await app.evaluate(({ globalShortcut }) =>
      ['Control+Alt+S', 'Control+Alt+H', 'Control+Alt+Space'].every((key) => !globalShortcut.isRegistered(key))))
    const refusals = await page.evaluate(async () => {
      await window.companion.overlay.toggle()
      const feed = await window.companion.feed.request({ op: 'list', account: 'shop', limit: 5 })
      return { feed: feed.ok, overlay: (await window.companion.state.snapshot()).data.state.overlay.open }
    })
    check('감춘 기능의 요청은 거절한다', !refusals.feed && !refusals.overlay, JSON.stringify(refusals))
    await go('채팅')
    const field = page.getByLabel('메시지 입력')
    await field.fill('대화만 켠 상태에서도 답해 줘'); await field.press('Enter')
    const answered = await page.locator('.line.seoha .bubble:not(.typing)', { hasText: '대화만 켠 상태에서도' }).last()
      .waitFor({ timeout: 60_000 }).then(() => true, () => false)
    check('대화는 그대로 된다', answered)

    mark('4. 감춘 기능 거절')

    // ---- 5. 친구가 둘(docs/desktop/design/characters.md 1·7절) ----
    // 전부 돌 때는 설정 시험이 테마를 '시스템'으로 남긴다. 나눠 돌 때도 캡처가 같은 밝기가 되게 한다.
    if (part === 'chat') await page.emulateMedia({ colorScheme: 'light' })
    const room = (id) => page.locator(`.stack.room[data-room="c:${id}"]`)
    const active = () => page.locator('.stack.room[data-active="true"]')
    await go('친구'); await sleep(500)
    const addrow = page.locator('.addrow', { hasText: '지우' })
    await addrow.waitFor({ timeout: 60_000 })
    // 대화 시작 카드(.intro)의 여백과 가운데 정렬이 섞이면 안 된다.
    check('친구 추가 줄의 소개는 이름 아래 왼쪽에 붙는다', await addrow.locator('.item-text .sub').evaluate((el) => {
      const style = getComputedStyle(el)
      return style.textAlign !== 'center' && style.paddingTop === '0px' && style.marginBottom === '0px'
    }))
    await page.getByRole('button', { name: '지우 추가' }).click({ timeout: 60_000 })
    await room('jiwoo').and(page.locator('[data-active="true"]')).waitFor({ timeout: 60_000 })
    await room('jiwoo').locator('.line.seoha .bubble:not(.typing)').first().waitFor({ timeout: 60_000 })
    check('추가한 친구의 방이 열리고 첫 인사가 온다', await page.locator('.who h1').textContent() === '지우')
    check('사진이 없는 친구는 첫 글자와 색', await page.locator('.who .avatar[data-tone]:not([data-tone="0"])').count() === 1)
    // 쓰던 글은 방마다 남는다.
    await active().getByLabel('메시지 입력').fill('지우에게 쓰던 말')
    await page.locator('.item[data-room="c:liria"]').click()
    check('다른 방의 입력칸에는 그 글이 없다', await active().getByLabel('메시지 입력').inputValue() === '')
    await active().getByLabel('메시지 입력').fill('리리아에게 쓰던 말')
    await page.keyboard.press('Control+Tab'); await sleep(400)
    check('Ctrl+Tab으로 방을 옮긴다', await page.locator('.who h1').textContent() === '지우')
    check('쓰던 글이 남는다', await active().getByLabel('메시지 입력').inputValue() === '지우에게 쓰던 말')
    // 키보드로 목록에서 방 열기.
    await page.locator('.item[data-room="c:liria"]').focus()
    await page.keyboard.press('Enter'); await sleep(400)
    check('목록에서 Enter로 연다', await page.locator('.who h1').textContent() === '지호')
    check('목록의 화면 낭독기 이름', /지우/.test(await page.locator('.item[data-room="c:jiwoo"]').getAttribute('aria-label') ?? ''))
    // 말이 있는 방에서 메뉴가 말풍선에 가리지 않고 눌린다.
    const covered = () => page.locator('.menu [role="menuitem"], .menu button').evaluateAll((items) => items.filter((item) => {
      const box = item.getBoundingClientRect()
      return !item.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    }).map((item) => item.textContent))
    await active().getByRole('button', { name: '채팅방 메뉴' }).click()
    check('방 메뉴의 항목이 가려지지 않는다', (await covered()).length === 0)
    await page.keyboard.press('Escape')
    await page.locator('.item[data-room="c:jiwoo"]').click({ button: 'right' })
    check('채팅 목록의 오른쪽 클릭 메뉴가 가려지지 않는다', (await covered()).length === 0)
    await page.locator('.menu-backdrop').click({ position: { x: 5, y: 5 } })
    // 보낸 직후 방을 옮기면 답은 그 방에 온다.
    await page.locator('.item[data-room="c:jiwoo"]').click()
    await active().getByLabel('메시지 입력').fill('지우만 받는 말')
    await active().getByLabel('메시지 입력').press('Enter')
    await page.locator('.item[data-room="c:liria"]').click()
    const unreadRow = page.locator('.item[data-room="c:jiwoo"] .badge')
    await unreadRow.waitFor({ timeout: 60_000 })
    check('다른 방의 답은 안 읽음으로 센다', await unreadRow.textContent() !== '0')
    check('보던 방은 바뀌지 않는다', await page.locator('.who h1').textContent() === '지호')
    check('답이 다른 방에 섞이지 않는다', await room('liria').getByText('지우만 받는 말').count() === 0)
    const gap = () => room('liria').locator('.messages').evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))
    await sleep(1000)
    check('돌아온 방은 끝을 보여 준다', await gap() < 8)
    await sleep(500); await shot('light', 'two-list-and-room')
    await page.locator('.item[data-room="c:jiwoo"]').click()
    await unreadRow.waitFor({ state: 'detached' })
    await shot('light', 'two-room-jiwoo')
    await go('친구'); await sleep(500); await shot('light', 'two-friends')
    await page.locator('[data-friend="c:jiwoo"]').click(); await sleep(700); await shot('light', 'two-profile')
    await page.getByRole('button', { name: '기억', exact: true }).click()
    await page.getByRole('button', { name: '기억 추가' }).click()
    await page.getByLabel('추가할 기억').fill('고수는 못 먹는다')
    await page.getByRole('button', { name: '추가', exact: true }).click()
    await page.getByText('직접 추가').first().waitFor({ timeout: 30_000 })
    await shot('light', 'two-drawer')
    check('기억은 그 친구의 것', await page.locator('.drawer').getByText('고수는 못 먹는다').count() === 1)
    // 좁은 창: 한 칸씩, 방에 뒤로 가기.
    await setView(420, 760)
    await go('채팅'); await sleep(600); await shot('light', 'narrow-room')
    check('좁은 창의 방에는 목록이 없다', !(await page.locator('.listpane').isVisible()))
    await active().locator('header button[aria-label="목록으로"]').click(); await sleep(400); await shot('light', 'narrow-list')
    check('뒤로 가면 목록', await page.locator('.listpane').isVisible())
    await fits('좁은 창')
    await setView(1280, 800)
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.locator('.item[data-room="c:jiwoo"]').click(); await sleep(500); await shot('dark', 'two-list-and-room')
    await page.emulateMedia({ colorScheme: 'light' })
    // 친구 삭제: 수를 보여 주고 지운다.
    await page.locator('.who .to-profile').click()
    await page.getByRole('button', { name: '친구 삭제' }).click()
    await page.getByText(/메시지 \d+개와 기억 \d+개가/).waitFor({ timeout: 30_000 })
    await shot('light', 'two-remove')
    await page.locator('dialog').getByRole('button', { name: '친구 삭제' }).click()
    // 지운 뒤에는 친구 화면으로 간다. 그 화면이 뜬 다음에 센다.
    await page.locator('[data-friend="c:liria"]').waitFor({ timeout: 30_000 })
    await page.locator('[data-friend="c:jiwoo"]').waitFor({ state: 'detached', timeout: 30_000 })
    check('지운 친구는 목록에서 빠진다', await page.locator('[data-friend]').count() === 1)
    mark('5. 친구 둘')
  }
  writeFileSync(join(out, 'checks.json'), JSON.stringify(checks, null, 1))
  console.log(`${checks.filter((c) => c.ok).length}/${checks.length} 통과`)
} finally {
  writeFileSync(join(out, 'console.json'), JSON.stringify(log, null, 1))
  const total = Math.round((Date.now() - started) / 100) / 10
  writeFileSync(join(out, 'timings.json'), JSON.stringify({ part, total, sections: timings }, null, 1))
  console.log(`시간 전체(${part}): ${total}초`)
  const errors = log.filter((line) => line.startsWith('error') || line.startsWith('pageerror'))
  if (errors.length) console.log(errors.slice(0, 10).join('\n'))
  await app.evaluate(({ app: a }) => a.quit()).catch(() => {})
  await app.close().catch(() => {})
  process.exitCode = checks.some((c) => !c.ok) || log.some((l) => l.startsWith('pageerror')) ? 1 : 0
}

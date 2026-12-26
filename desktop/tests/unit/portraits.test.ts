/** 프로필 이미지(docs/desktop/design/portraits.md). OpenAI는 부르지 않고 가짜 응답을 쓴다. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { requests } from '../../src/main/ipc/contract'
import { Portraits, type PortraitDeps } from '../../src/main/images/portraits'
import { IMAGE_MODEL, IMAGES_URL, type ImageRequest } from '../../src/main/images/provider'
import type { Subject } from '../../src/main/images/recipe'
import { CHANNEL } from '../../src/shared/ipc'
import { cropRect, imageType } from '../../src/shared/portrait'

const KEY = 'sk-test-key-0000'
const SUBJECT: Subject = { appearance: '은빛 머리의 스물세 살 여성.', age: null, personality: ['차분함'], intro: '메이드예요.' }
const image = () => new Response(JSON.stringify({ data: [{ b64_json: Buffer.from('raw').toString('base64') }] }))
const refused = (status: number, error: object = {}) => new Response(JSON.stringify({ error }), { status })

let home: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'portraits-')) })
afterEach(() => rmSync(home, { recursive: true, force: true }))

function setup(options: { respond?: (init: RequestInit) => Response | Promise<Response>; characters?: string[] } = {}) {
  for (const id of options.characters ?? ['liria', 'jiwoo']) mkdirSync(join(home, id), { recursive: true })
  const calls: { url: string; init: RequestInit; body: Record<string, unknown> }[] = []
  const logs: unknown[] = []
  const state = { style: true, key: KEY as string | null, auto: true, pending: [] as string[], pack: null as string | null,
    subject: SUBJECT as Subject | 'gone' | null, respond: options.respond ?? (() => image()) }
  const request: ImageRequest = async (url, init) => {
    calls.push({ url, init, body: Object.fromEntries(init.body as FormData) })
    return state.respond(init)
  }
  const deps: PortraitDeps = {
    home: () => home,
    hasKey: () => !!state.key,
    loadKey: async () => state.key,
    auto: () => state.auto,
    pending: () => state.pending,
    setPending: (ids) => { state.pending = ids },
    describe: async () => state.subject,
    normalize: (bytes) => (bytes.length ? Buffer.from(`jpeg:${bytes}`) : null),
    packFace: (id) => (id === 'liria' ? state.pack : null),
    art: { style: () => (state.style ? Buffer.from('style') : null), character: () => null },
    changed: () => {},
    used: () => {},
    log: (...args) => { logs.push(args) },
    request,
  }
  const portraits = new Portraits(deps)
  const photo = (id: string) => (existsSync(join(home, id, 'photo.jpg')) ? readFileSync(join(home, id, 'photo.jpg'), 'utf8') : null)
  return { portraits, deps, state, calls, logs, photo, view: (id: string) => portraits.view(id, null) }
}

/** 답을 나중에 주는 가짜. */
function held() {
  let release!: (response: Response) => void
  const promise = new Promise<Response>((done) => { release = done })
  return { respond: () => promise, release }
}

describe('자동 생성', () => {
  it('친구를 추가하면 한 번 만들고 다시 켜도 되풀이하지 않는다', async () => {
    const first = setup()
    await first.portraits.added('jiwoo')
    expect(first.photo('jiwoo')).toBe('jpeg:raw')
    expect(first.view('jiwoo')).toMatchObject({ face: expect.stringMatching(/^pack:\/\/face\/jiwoo\?v=\d+$/),
      portrait: { source: 'ai', busy: false, error: null } })
    await first.portraits.added('jiwoo')
    await first.portraits.drain()
    expect(first.calls).toHaveLength(1)
    const again = setup()
    again.portraits.remove('jiwoo')
    await again.portraits.added('jiwoo')
    expect(again.calls).toHaveLength(0)
  })

  it('실패해도 한 번만 시도한다', async () => {
    const first = setup({ respond: () => refused(500) })
    await first.portraits.added('jiwoo')
    expect(first.view('jiwoo')).toEqual({ face: null, portrait: { source: null, busy: false, error: 'failed' } })
    const again = setup()
    await again.portraits.added('jiwoo')
    await again.portraits.drain()
    expect(again.calls).toHaveLength(0)
  })

  it.each([
    ['키가 없으면', (state: ReturnType<typeof setup>['state']) => { state.key = null }],
    ['꺼 두면', (state: ReturnType<typeof setup>['state']) => { state.auto = false }],
  ])('%s 부르지 않고 기다리지도 않는다', async (_, change) => {
    const { portraits, state, calls } = setup()
    change(state)
    await portraits.added('jiwoo')
    state.key = KEY
    state.auto = true
    await portraits.drain()
    expect([calls.length, state.pending]).toEqual([0, []])
  })

  it('팩의 얼굴이 있으면 만들지 않는다', async () => {
    const { portraits, state, calls, view } = setup()
    state.pack = 'pack://pack/face.webp'
    await portraits.added('liria')
    expect(calls).toHaveLength(0)
    expect(view('liria').face).toBe(state.pack)
  })

  it('엔진이 아직 없으면 기다렸다가 만든다', async () => {
    const { portraits, state, calls } = setup()
    state.subject = null
    await portraits.added('jiwoo')
    expect([calls.length, state.pending]).toEqual([0, ['jiwoo']])
    state.subject = SUBJECT
    await portraits.drain()
    expect([calls.length, state.pending]).toEqual([1, []])
  })

  it('만드는 동안 다시 불러도 한 번만 부른다', async () => {
    const wait = held()
    const { portraits, calls, view } = setup({ respond: wait.respond })
    const jobs = [portraits.added('jiwoo'), portraits.drain(), portraits.generate('jiwoo')]
    await new Promise((done) => setTimeout(done, 0))
    expect(view('jiwoo').portrait.busy).toBe(true)
    wait.release(image())
    await Promise.all(jobs)
    expect(calls).toHaveLength(1)
  })

  it('만드는 중에 친구를 지우면 결과를 버린다', async () => {
    const wait = held()
    const { portraits, photo, calls } = setup({ respond: wait.respond })
    const job = portraits.added('jiwoo')
    await new Promise((done) => setTimeout(done, 0))
    portraits.forget('jiwoo')
    expect(calls[0]!.init.signal!.aborted).toBe(true)
    rmSync(join(home, 'jiwoo'), { recursive: true })
    wait.release(image())
    await job
    expect([photo('jiwoo'), existsSync(join(home, 'jiwoo'))]).toEqual([null, false])
  })

  it('모든 데이터 삭제는 기다리던 것까지 버린다', async () => {
    const wait = held()
    const { portraits, state, photo } = setup({ respond: wait.respond })
    const job = portraits.added('jiwoo')
    await new Promise((done) => setTimeout(done, 0))
    portraits.reset()
    wait.release(image())
    await job
    expect([photo('jiwoo'), state.pending]).toEqual([null, []])
  })
})

describe('직접 바꾸기', () => {
  it('직접 고른 것이 팩과 AI보다 먼저이고, 제거하면 팩으로 돌아간다', async () => {
    const { portraits, state, view, photo } = setup()
    state.pack = 'pack://pack/face.webp'
    expect(portraits.save('liria', Buffer.from('mine'))).toBe(true)
    expect(photo('liria')).toBe('jpeg:mine')
    expect(view('liria').face).toMatch(/^pack:\/\/face\/liria/)
    expect(portraits.icon('liria', null)?.toString()).toBe('jpeg:mine')
    portraits.remove('liria')
    expect(view('liria')).toMatchObject({ face: state.pack, portrait: { source: null } })
    expect([photo('liria'), portraits.icon('liria', null)]).toEqual([null, null])
  })

  it('"AI로 생성"은 누를 때마다 부르고 직접 정한 것이 된다', async () => {
    const { portraits, state, calls, view } = setup()
    state.pack = 'pack://pack/face.webp'
    state.auto = false
    await portraits.generate('liria')
    await portraits.generate('liria')
    expect(calls).toHaveLength(2)
    expect(view('liria').portrait.source).toBe('user')
    expect(view('liria').face).toMatch(/^pack:\/\/face\/liria/)
  })

  it('다시 생성이 실패하면 지금 이미지를 지킨다', async () => {
    const { portraits, state, view, photo } = setup()
    portraits.save('jiwoo', Buffer.from('mine'))
    state.respond = () => refused(429, { type: 'insufficient_quota' })
    await portraits.generate('jiwoo')
    expect([photo('jiwoo'), view('jiwoo').portrait.error]).toEqual(['jpeg:mine', 'quota'])
  })

  it('만드는 중에 직접 고르면 고른 것을 쓴다', async () => {
    const wait = held()
    const { portraits, photo } = setup({ respond: wait.respond })
    const job = portraits.added('jiwoo')
    await new Promise((done) => setTimeout(done, 0))
    portraits.save('jiwoo', Buffer.from('mine'))
    wait.release(image())
    await job
    expect(photo('jiwoo')).toBe('jpeg:mine')
  })

  it('방마다 섞이지 않고, 폴더 밖의 id는 받지 않는다', async () => {
    const { portraits, view } = setup()
    portraits.save('jiwoo', Buffer.from('jiwoo'))
    expect(view('liria').face).toBeNull()
    expect(portraits.file('jiwoo')?.toString()).toBe('jpeg:jiwoo')
    expect(portraits.file('liria')).toBeNull()
    expect(portraits.file('../jiwoo')).toBeNull()
    await portraits.generate('..')
    expect(portraits.save('..', Buffer.from('x'))).toBe(false)
  })
})

describe('보내는 내용', () => {
  it('정한 모델과 캐릭터 설정만 보내고 키는 머리글에만 둔다', async () => {
    const { portraits, calls, logs } = setup()
    await portraits.added('jiwoo')
    const [{ url, init, body }] = calls as [(typeof calls)[number]]
    expect(url).toBe(`${IMAGES_URL}/edits`)
    expect(init.headers).toEqual({ Authorization: `Bearer ${KEY}` })
    expect(body).toEqual({ model: IMAGE_MODEL.id, quality: 'medium', size: '816x816', n: '1',
      output_format: 'png', background: 'opaque', prompt: expect.any(String), 'image[]': expect.any(File) })
    expect(body.prompt).toContain(SUBJECT.appearance)
    expect(body.prompt).not.toContain(SUBJECT.intro)
    expect(logs).toEqual([])
  })

  it('화풍 그림이 없으면 부르지 않는다. 다른 화풍에 요금을 쓰지 않게', async () => {
    const { portraits, state, calls, view } = setup()
    state.style = false
    await portraits.generate('jiwoo')
    expect([calls.length, view('jiwoo').portrait.error]).toEqual([0, 'failed'])
  })

  it('응답의 토큰 수만 로그에 남긴다', async () => {
    const { portraits, logs } = setup({ respond: () => new Response(JSON.stringify({
      data: [{ b64_json: Buffer.from('raw').toString('base64') }],
      usage: { input_tokens: 210, output_tokens: 300, total_tokens: 510 } })) })
    await portraits.generate('jiwoo')
    expect(logs).toEqual([['image.usage', { purpose: 'portrait', size: '816x816', textTokens: 0, imageTokens: 210, outputTokens: 300 }]])
  })

  it('외모가 없으면 나이, 정한 외모, 성격, 소개로 만든다', async () => {
    const { portraits, state, calls } = setup()
    state.subject = { appearance: '', age: 31, personality: ['다정함', '꼼꼼함'], intro: '카페 사장' }
    await portraits.generate('jiwoo')
    for (const part of ['31세', '외모: ', '다정함, 꼼꼼함', '카페 사장', 'adult']) expect(calls[0]!.body.prompt).toContain(part)
  })

  it.each([
    [401, {}, 'key'],
    [403, { message: 'Your organization must be verified to use the model' }, 'verify'],
    [403, { message: 'Project does not have access' }, 'denied'],
    [404, { code: 'model_not_found' }, 'denied'],
    [429, { type: 'insufficient_quota', code: 'credit_balance_exhausted' }, 'quota'],
    [429, { code: 'project_spend_limit_exceeded' }, 'quota'],
    [429, { code: 'rate_limit_exceeded' }, 'rate'],
    [400, { code: 'moderation_blocked' }, 'safety'],
    [400, { code: 'billing_hard_limit_reached' }, 'quota'],
    [503, {}, 'failed'],
  ])('%i %j → %s, 로그에는 종류만 남는다', async (status, error, kind) => {
    const { portraits, view, logs } = setup({ respond: () => refused(status, error) })
    await portraits.generate('jiwoo')
    expect(view('jiwoo').portrait.error).toBe(kind)
    expect(logs).toEqual([['image.failed', { purpose: 'portrait', kind, status }]])
  })

  it('연결이 끊기면 network, 빈 응답이면 failed', async () => {
    const offline = setup({ respond: () => { throw new TypeError('fetch failed') } })
    await offline.portraits.generate('jiwoo')
    expect(offline.view('jiwoo').portrait.error).toBe('network')
    offline.state.respond = () => new Response('{"data":[]}')
    await offline.portraits.generate('jiwoo')
    expect(offline.view('jiwoo').portrait.error).toBe('failed')
  })
})

describe('파일과 자르기', () => {
  it('내용으로 PNG, JPEG, WebP만 받는다', () => {
    expect(imageType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png')
    expect(imageType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1]))).toBe('image/jpeg')
    expect(imageType(Buffer.from('RIFF0000WEBPVP8 '))).toBe('image/webp')
    for (const text of ['<svg xmlns="http://www.w3.org/2000/svg"/>', 'GIF89a', '']) expect(imageType(Buffer.from(text))).toBeNull()
  })

  it('자르는 자리는 늘 원본 안이다', () => {
    expect(cropRect(1000, 500, { zoom: 1, x: 0.5, y: 0.5 })).toEqual({ left: 250, top: 0, side: 500 })
    expect(cropRect(1000, 500, { zoom: 2, x: 0, y: 1 })).toEqual({ left: 0, top: 250, side: 250 })
    expect(cropRect(1000, 500, { zoom: 99, x: 1, y: 0 })).toEqual({ left: 875, top: 0, side: 125 })
  })

  it('화면의 요청은 앱 창에서만, 자른 크기까지만 받는다', () => {
    const { args, windows } = requests[CHANNEL.portrait]
    expect(windows).toEqual(['app'])
    expect(args.safeParse({ op: 'save', roomId: 'c:jiwoo', bytes: new Uint8Array(10) }).success).toBe(true)
    expect(args.safeParse({ op: 'save', roomId: 'c:jiwoo', bytes: new Uint8Array(2 * 1024 * 1024) }).success).toBe(false)
    expect(args.safeParse({ op: 'generate', roomId: '../x' }).success).toBe(false)
    expect(args.safeParse({ op: 'pick', path: 'C:/x.png' }).success).toBe(false)
  })
})

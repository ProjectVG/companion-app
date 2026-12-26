/** 공용 이미지 모듈(docs/desktop/design/images.md). OpenAI는 부르지 않고 가짜 응답을 쓴다. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { bundledArt } from '../../src/main/images/art'
import { UsageLedger } from '../../src/main/images/jobs'
import { ImageLibrary } from '../../src/main/images/library'
import { Portraits, type PortraitDeps } from '../../src/main/images/portraits'
import { imageUsd, openAiImages, IMAGES_URL, type ImageRequest, type Usage } from '../../src/main/images/provider'
import { pickLooks, pickVariation, PURPOSES, recipe, SAFETY, VARIATIONS, type Category, type Purpose, type Subject } from '../../src/main/images/recipe'
import { imageType, imageUsageText } from '../../src/shared/portrait'

const SUBJECT: Subject = { appearance: '은빛 머리의 스물세 살 여성.', outfit: '남색 재킷', age: 23, personality: ['차분함'], intro: '메이드예요.' }
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0])
const FACE = Buffer.concat([JPEG, Buffer.from('face')])
const STYLE = Buffer.concat([JPEG, Buffer.from('style')])
const BASE = Buffer.concat([JPEG, Buffer.from('base')])
const OUTFIT = Buffer.concat([PNG, Buffer.from('outfit')])
const EVERY: Purpose[] = ['portrait', 'item', 'selfie', 'scene']
const all = { subject: SUBJECT, variation: { expression: '웃음', background: '바닷가' }, scene: '카페에 있다', item: '체크무늬 셔츠', face: FACE, outfit: OUTFIT, style: STYLE }
const first = () => 0

let home: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'images-')) })
afterEach(() => rmSync(home, { recursive: true, force: true }))

describe('용도별 조합', () => {
  it.each(EVERY)('%s: 성인, 단정한 옷, 흉내 금지가 들어간다', (purpose) => {
    const { prompt } = recipe(purpose, all)
    expect(prompt).toContain(SAFETY)
    for (const part of ['clearly an adult, with an adult face and body proportions', 'modest', 'No nudity', 'Do not imitate any real person, specific artist, or existing work']) expect(prompt).toContain(part)
  })

  // "작은 원으로 보인다"고 적었더니 모델이 원을 그리고 네 모서리를 비웠다.
  it.each(EVERY)('%s: 원을 말하지 않는다', (purpose) => {
    expect(recipe(purpose, all).prompt).not.toMatch(/circle|circular/i)
  })

  it('얼굴 그림체는 사람이 나오는 용도에만 붙는다', () => {
    for (const purpose of ['portrait', 'selfie'] as const) expect(recipe(purpose, all).prompt).toContain('Figure: ')
    for (const purpose of ['item', 'scene'] as const) expect(recipe(purpose, all).prompt).not.toContain('Figure: ')
  })

  it.each(EVERY)('%s: 화풍의 기준 그림이 마지막에 붙고, 없으면 만들지 않는다', (purpose) => {
    const { prompt, refs } = recipe(purpose, all)
    expect(refs.at(-1)).toBe(STYLE)
    expect(prompt).toContain(`Image ${refs.length} is the style reference.`)
    expect(() => recipe(purpose, { ...all, style: undefined })).toThrow()
  })

  it('프로필은 정체성, 기본 옷, 변화. 기준 얼굴이 있으면 같은 사람으로', () => {
    const order = recipe('portrait', { ...all, face: undefined, outfit: undefined })
    expect(order.refs).toEqual([STYLE])
    expect(recipe('portrait', { ...all, outfit: undefined }).refs).toEqual([FACE, STYLE])
    for (const part of [SUBJECT.appearance, 'Outfit:\n남색 재킷', '표정: 웃음', '배경: 바닷가', 'all four corners', 'no border, frame, or vignette']) expect(order.prompt).toContain(part)
    expect(order.prompt).not.toMatch(/카페에 있다|체크무늬|is the character/)
  })

  it('옷·물건은 물건 설명만', () => {
    const order = recipe('item', all)
    expect(order.refs).toEqual([STYLE])
    expect(order.prompt).toContain('체크무늬 셔츠')
    for (const absent of [SUBJECT.appearance, '카페에 있다', '표정']) expect(order.prompt).not.toContain(absent)
  })

  it('입은 모습은 기준 얼굴과 옷의 역할을 적고, 배경은 장면이 정한다', () => {
    const order = recipe('selfie', all)
    expect(order.refs).toEqual([FACE, OUTFIT, STYLE])
    expect(order.prompt).toMatch(/Image 1 is the character[^\n]+\nImage 2 is the clothing[^\n]+Do not use any face or body/)
    for (const part of [SUBJECT.appearance, '카페에 있다', '표정: 웃음']) expect(order.prompt).toContain(part)
    expect(order.prompt).not.toContain('바닷가')
  })

  it('복장: 옷 그림, 다른 옷 글, 기본 옷 차례로 하나만', () => {
    const image = recipe('selfie', { ...all, wear: '노란 우비' }).prompt
    expect(image).toContain('Outfit: exactly the clothing in Image 2.')
    expect(image).not.toMatch(/노란 우비|남색 재킷/)
    const words = recipe('selfie', { ...all, outfit: undefined, wear: '승화의 노란 우비', privateNames: ['승화'] }).prompt
    expect(words).toContain('Outfit:\n의 노란 우비')
    expect(words).not.toMatch(/승화|남색 재킷/)
  })

  it('옷이 없으면 얼굴만, 얼굴이 없으면 만들지 않는다', () => {
    const order = recipe('selfie', { ...all, outfit: undefined })
    expect(order.refs).toEqual([FACE, STYLE])
    expect(order.prompt).not.toContain('is the clothing')
    expect(() => recipe('selfie', { ...all, face: undefined })).toThrow()
  })

  it('음식·풍경은 장면만', () => {
    const order = recipe('scene', all)
    expect(order.refs).toEqual([STYLE])
    expect(order.prompt).toContain('카페에 있다')
    expect(order.prompt).not.toContain(SUBJECT.appearance)
  })

  it('외모 글이 있으면 성격과 소개는 보내지 않는다', () => {
    const { prompt } = recipe('portrait', all)
    for (const absent of [SUBJECT.intro, '차분함']) expect(prompt).not.toContain(absent)
  })

  it('장면에 든 이름은 지우고 300자로 자른다', () => {
    const { prompt } = recipe('scene', { style: STYLE, scene: `승화랑 주인님 이야기 ${'가'.repeat(400)}`, privateNames: ['승화', '주인님', ''] })
    expect(prompt).not.toMatch(/승화|주인님/)
    expect(prompt.split('Scene:\n')[1]).toHaveLength(300)
  })
})

describe('무작위 조합', () => {
  const every = PURPOSES.portrait.vary

  it('난수대로 항목마다 고른다', () => {
    expect(pickVariation(every, {}, {}, first)).toEqual(Object.fromEntries(every.map((c) => [c, VARIATIONS[c][0]])))
    expect(pickVariation(every, {}, {}, () => 0.999).expression).toBe(VARIATIONS.expression.at(-1))
  })

  it('직전 값은 다시 고르지 않는다', () => {
    let previous = pickVariation(every, {}, {}, first)
    for (let i = 0; i < 20; i += 1) {
      const next = pickVariation(every, {}, previous, first)
      for (const category of every) expect(next[category]).not.toBe(previous[category])
      previous = next
    }
  })

  it('캐릭터가 정한 목록은 공통 목록 대신 쓰고, 하나뿐이면 그것을 쓴다', () => {
    const mood: Partial<Record<Category, string[]>> = { expression: ['가', '나'], background: ['하나'] }
    const next = pickVariation(every, mood, { expression: '가', background: '하나' }, first)
    expect([next.expression, next.background, next.angle]).toEqual(['나', '하나', VARIATIONS.angle[0]])
  })

  it('프로필은 빛을 따로 고르지 않는다. 배경에 적힌 시간과 어긋나지 않게', () => {
    expect(every).not.toContain('light')
    expect(PURPOSES.selfie.vary).toContain('light')
  })

  it('외모는 머리, 눈, 특징', () => {
    expect(pickLooks(first).split(', ')).toHaveLength(3)
    expect(pickLooks(first)).toContain('눈')
    expect(pickLooks(() => 0.999)).not.toBe(pickLooks(first))
  })
})

describe('공급자', () => {
  const order = recipe('selfie', all)
  const auth = () => ({ key: 'sk-test', signal: new AbortController().signal })
  const answer = (usage?: object) => new Response(JSON.stringify({ data: [{ b64_json: 'aGk=' }], usage }))

  it('기준 그림이 있으면 edits에 multipart로 순서대로 보낸다', async () => {
    let sent: { url: string; init: RequestInit } | undefined
    const provider = openAiImages(async (url, init) => { sent = { url, init }; return answer() })
    await provider.generate(order, auth())
    expect(sent!.url).toBe(`${IMAGES_URL}/edits`)
    expect(sent!.init.headers).toEqual({ Authorization: 'Bearer sk-test' })
    const form = sent!.init.body as FormData
    expect([...form.keys()]).toEqual(['model', 'prompt', 'n', 'size', 'quality', 'output_format', 'background', 'image[]', 'image[]', 'image[]'])
    const images = form.getAll('image[]') as File[]
    expect(images.map((file) => [file.name, file.type])).toEqual([['ref1.jpeg', 'image/jpeg'], ['ref2.png', 'image/png'], ['ref3.jpeg', 'image/jpeg']])
    expect(Buffer.from(await images[0]!.arrayBuffer())).toEqual(FACE)
  })

  it.each([
    [{ input_tokens: 900, output_tokens: 439, input_tokens_details: { text_tokens: 100, image_tokens: 800 } }, { textTokens: 100, imageTokens: 800, outputTokens: 439 }],
    [{ input_tokens: 900, output_tokens: 439 }, { textTokens: 0, imageTokens: 900, outputTokens: 439 }],
    [undefined, null],
  ])('usage %j', async (usage, expected) => {
    const provider = openAiImages(async () => answer(usage))
    expect((await provider.generate(order, auth())).usage).toEqual(expected)
  })
})

describe('외모 고정과 기준 얼굴', () => {
  function setup() {
    for (const id of ['jiwoo', 'made']) mkdirSync(join(home, id), { recursive: true })
    const prompts: string[] = []
    const sent: Promise<string[]>[] = []
    const used: (Usage | null)[] = []
    let count = 0
    const request: ImageRequest = async (_, init) => {
      const form = init.body as FormData
      prompts.push(String(form.get('prompt')))
      sent.push(Promise.all((form.getAll('image[]') as File[]).map((file) => file.text())))
      count += 1
      return new Response(JSON.stringify({ data: [{ b64_json: Buffer.from(`ai${count}`).toString('base64') }] }))
    }
    const state = { subject: { ...SUBJECT, appearance: '' } as Subject, random: 0 }
    const deps: PortraitDeps = {
      home: () => home, hasKey: () => true, loadKey: async () => 'sk', auto: () => true, pending: () => [], setPending: () => {},
      describe: async () => state.subject, normalize: (bytes) => bytes, packFace: () => null,
      art: { style: () => Buffer.from('style'), character: (name) => (name === 'base' ? BASE : null) }, changed: () => {},
      used: (usage) => used.push(usage), log: () => {}, request, random: () => state.random,
    }
    const portraits = new Portraits(deps)
    const face = (id: string) => portraits.library.face(id)?.toString() ?? null
    const meta = (id: string) => portraits.library.meta(id)
    return { portraits, state, prompts, sent, used, face, meta }
  }

  it('외모가 비면 한 번만 정해 그대로 쓰고, 제거해도 남는다', async () => {
    const { portraits, state, prompts, used } = setup()
    await portraits.generate('made')
    const looks = portraits.library.looks('made')!
    expect(prompts[0]).toContain(looks)
    state.random = 0.999
    portraits.remove('made')
    await portraits.generate('made')
    expect(prompts[1]).toContain(looks)
    expect(portraits.library.looks('made')).toBe(looks)
    expect(used).toEqual([null, null])
  })

  it('외모가 있으면 뽑지 않는다', async () => {
    const { portraits, state } = setup()
    state.subject = SUBJECT
    await portraits.generate('jiwoo')
    expect(existsSync(join(home, 'jiwoo', 'images', 'looks.json'))).toBe(false)
  })

  it('고른 조합을 남기고 다시 만들 때 피한다', async () => {
    const { portraits, meta } = setup()
    await portraits.generate('jiwoo')
    const before = meta('jiwoo').variation!
    portraits.remove('jiwoo')
    await portraits.generate('jiwoo')
    for (const category of PURPOSES.portrait.vary) expect(meta('jiwoo').variation![category]).not.toBe(before[category])
  })

  it('AI로 만든 것만 기준 얼굴이 되고, 그 위에 파일을 골라도 남는다', async () => {
    const { portraits, face } = setup()
    portraits.save('jiwoo', Buffer.from('mine'))
    expect(face('jiwoo')).toBeNull()
    await portraits.generate('jiwoo')
    expect(face('jiwoo')).toBe('ai1')
    portraits.save('jiwoo', Buffer.from('mine'))
    expect([face('jiwoo'), portraits.file('jiwoo')?.toString()]).toEqual(['ai1', 'mine'])
    // 고른 파일을 제거해도 그 밑의 AI 얼굴은 남는다.
    portraits.remove('jiwoo')
    expect(face('jiwoo')).toBe('ai1')
  })

  it('다시 만들어도 처음 얼굴을 기준으로 쓴다. 제거하면 새 얼굴이다', async () => {
    const { portraits, sent, face } = setup()
    for (let i = 0; i < 3; i += 1) await portraits.generate('jiwoo')
    expect(await Promise.all(sent)).toEqual([['style'], ['ai1', 'style'], ['ai1', 'style']])
    expect([face('jiwoo'), portraits.file('jiwoo')?.toString()]).toEqual(['ai1', 'ai3'])
    portraits.remove('jiwoo')
    await portraits.generate('jiwoo')
    expect((await Promise.all(sent))[3]).toEqual(['style'])
    expect(face('jiwoo')).toBe('ai4')
  })

  it('앱에 담긴 기준 얼굴이 먼저고, 사용자가 고른 파일은 보내지 않는다', async () => {
    const { portraits, state, sent } = setup()
    portraits.save('jiwoo', Buffer.from('mine'))
    await portraits.generate('jiwoo')
    state.subject = { ...SUBJECT, base: 'base' }
    await portraits.generate('jiwoo')
    expect(await Promise.all(sent)).toEqual([['style'], [BASE.toString(), 'style']])
  })

  it('준비된 캐릭터의 기준 그림이 앱에 담겨 있고, 폴더 밖은 읽지 않는다', () => {
    const art = bundledArt(join(__dirname, '../../art'))
    expect(imageType(art.style()!)).toBe('image/jpeg')
    for (const id of ['liria', 'jiwoo']) {
      const { portrait_base: base } = JSON.parse(readFileSync(join(__dirname, '../../../engine/characters', `${id}.json`), 'utf8'))
      expect(imageType(art.character(base)!)).toBe('image/jpeg')
    }
    for (const name of ['../style', 'nobody', '']) expect(art.character(name)).toBeNull()
  })

  it('보이던 AI 얼굴을 제거하면 기준 얼굴도 지운다', async () => {
    const { portraits, face } = setup()
    await portraits.generate('jiwoo')
    portraits.remove('jiwoo')
    expect(face('jiwoo')).toBeNull()
  })

  const legacy = (meta: object) => {
    writeFileSync(join(home, 'jiwoo', 'photo.jpg'), 'old')
    writeFileSync(join(home, 'jiwoo', 'photo.json'), JSON.stringify(meta))
  }

  it('옛 기록의 ai는 자동 생성이 분명하므로 기준이 되고, 파일을 고르기 전에 옮겨 둔다', () => {
    const { portraits, face } = setup()
    legacy({ source: 'ai', tried: true })
    expect(face('jiwoo')).toBe('old')
    portraits.save('jiwoo', Buffer.from('mine'))
    expect([face('jiwoo'), portraits.file('jiwoo')?.toString()]).toEqual(['old', 'mine'])
  })

  it.each([[{ source: 'user' }], [{}]])('구분할 수 없는 옛 기록 %j은 기준으로 쓰지 않는다', (meta) => {
    const { portraits, face, meta: read } = setup()
    legacy(meta)
    expect(face('jiwoo')).toBeNull()
    expect(portraits.view('jiwoo', null).face).toMatch(/^pack:\/\/face\/jiwoo/)
    portraits.save('jiwoo', Buffer.from('mine'))
    expect(face('jiwoo')).toBeNull()
    expect(read('jiwoo').made).toBe('file')
  })

  it('지운 친구의 폴더는 다시 만들지 않는다', () => {
    const library = new ImageLibrary(() => home)
    expect(library.saveLooks('gone', 'x')).toBe(false)
    expect(library.saveDrawn('gone', JPEG, 'ai', {})).toBe(false)
    expect(existsSync(join(home, 'gone'))).toBe(false)
  })
})

describe('사용량', () => {
  const usage = { textTokens: 100_000, imageTokens: 200_000, outputTokens: 300_000 }

  it('글 입력, 그림 입력, 출력의 단가가 다르다', () => {
    expect(imageUsd(usage)).toBeCloseTo(0.5 + 1.6 + 9)
  })

  it('달마다 따로 세고, 토큰 수가 없으면 장수만 센다', () => {
    let now = new Date(2026, 11, 31, 23)
    const path = join(home, 'usage.json')
    const ledger = new UsageLedger(path, () => now)
    ledger.add(null)
    expect(ledger.summary()).toEqual({ images: 1, usd: null })
    ledger.add({ textTokens: 100, imageTokens: 0, outputTokens: 439 })
    expect(new UsageLedger(path, () => now).summary()).toEqual({ images: 2, usd: imageUsd({ textTokens: 100, imageTokens: 0, outputTokens: 439 }) })
    now = new Date(2027, 0, 1)
    expect(ledger.summary()).toEqual({ images: 0, usd: null })
    ledger.clear()
    expect(existsSync(path)).toBe(false)
  })

  it('기록에는 숫자만 남는다', () => {
    const path = join(home, 'usage.json')
    new UsageLedger(path, () => new Date(2026, 11, 1)).add(usage)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ '2026-12': { images: 1, priced: 1, ...usage } })
  })

  it('화면에는 약을 붙인다', () => {
    expect(imageUsageText({ images: 0, usd: null })).toBe('0장')
    expect(imageUsageText({ images: 3, usd: 0.0396 })).toBe('3장 · 약 $0.040 (53원)')
  })
})

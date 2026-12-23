import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { allowed, requests } from '../../src/main/ipc/contract'
import { loadScenes } from '../../src/main/pack/scenes'
import { engineLaunch } from '../../src/main/supervisor/engine'
import { buildRows, toMessages } from '../../src/renderer/app/chat/timeline'
import { backgroundFor, layersFor, placeStatus, timeLabel } from '../../src/renderer/app/visit/scene'
import { CHANNEL } from '../../src/shared/ipc'
import type { EngineEvent } from '../../src/shared/engine-types'
import type { PlaceState, Scene } from '../../src/shared/visit'

const PACK = fileURLToPath(new URL('../fixtures/scene-pack', import.meta.url))
const temps: string[] = []
afterEach(() => temps.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

function copyPack(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pack-'))
  temps.push(dir)
  cpSync(PACK, dir, { recursive: true })
  return dir
}

function edit(dir: string, file: string, change: (data: any) => void): void {
  const path = join(dir, file)
  const data = JSON.parse(readFileSync(path, 'utf8'))
  change(data)
  writeFileSync(path, JSON.stringify(data))
}

describe('장면 팩', () => {
  it('두 장소의 배경과 물건을 읽는다', () => {
    const { scenes } = loadScenes(PACK)
    expect(scenes.map((scene) => scene.place)).toEqual(['shop', 'home'])
    const shop = scenes[0]!
    expect(shop.backgrounds.night).toBe('pack://pack/scenes/shop/bg-night.png')
    expect(shop.objects).toHaveLength(6)
    expect(shop.objects.find((o) => o.id === 'dust')).toMatchObject({ actor: 'cat', verbs: ['pet', 'look'] })
  })

  it('깊이층은 세 장이 다 있는 시간대만 쓴다', () => {
    const dir = copyPack()
    for (const name of ['back-day', 'mid-day', 'front-day', 'back-night', 'mid-night']) {
      mkdirSync(join(dir, 'scenes/shop/layers'), { recursive: true })
      writeFileSync(join(dir, `scenes/shop/layers/${name}.png`), '')
    }
    edit(dir, 'scenes/shop/scene.json', (scene) => {
      scene.layers = {
        day: { back: 'layers/back-day.png', mid: 'layers/mid-day.png', front: 'layers/front-day.png' },
        night: { back: 'layers/back-night.png', mid: 'layers/mid-night.png', front: 'layers/front-night.png' },
      }
    })
    const shop = loadScenes(dir).scenes[0]!
    expect(Object.keys(shop.layers)).toEqual(['day'])
    expect(shop.layers.day).toEqual({ back: 'pack://pack/scenes/shop/layers/back-day.png',
      mid: 'pack://pack/scenes/shop/layers/mid-day.png', front: 'pack://pack/scenes/shop/layers/front-day.png' })
    // 시험 팩(깊이층 day·night 두 시간대)은 두 시간대를 그대로 읽는다
    expect(Object.keys(loadScenes(PACK).scenes[0]!.layers)).toEqual(['day', 'night'])
  })

  it('바깥 그림은 파일이 있는 시간대만 읽는다', () => {
    const scenes = loadScenes(PACK).scenes
    expect(Object.keys(scenes[0]!.outside)).toEqual(['day', 'night'])
    expect(scenes[0]!.outside.day).toBe('pack://pack/scenes/shop/outside-day.webp')
    expect(Object.keys(scenes[1]!.outside)).toEqual(['day', 'night'])
    const dir = copyPack()
    edit(dir, 'scenes/shop/scene.json', (scene) => { scene.outside = { day: 'outside-none.webp' } })
    expect(loadScenes(dir).scenes[0]!.outside).toEqual({})
  })

  it('팩이 없거나 다른 캐릭터면 놀러 갈 곳이 없다', () => {
    expect(loadScenes(null).scenes).toEqual([])
    expect(loadScenes(PACK, 'other').scenes).toEqual([])
    expect(loadScenes(join(PACK, 'none')).scenes).toEqual([])
  })

  it('잘못된 장면은 그 장소만 빠진다', () => {
    const dir = copyPack()
    const warnings: string[] = []
    edit(dir, 'scenes/home/scene.json', (scene) => { scene.objects[0].rect = [0, 0, 2, 1] })
    expect(loadScenes(dir, 'default', (w) => warnings.push(w)).scenes.map((s) => s.place)).toEqual(['shop'])
    expect(warnings).toEqual(['pack_invalid:schema:scenes/home/scene.json'])
  })

  it('팩 밖의 파일은 쓰지 않는다', () => {
    const dir = copyPack()
    edit(dir, 'scenes/shop/scene.json', (scene) => {
      scene.backgrounds = { day: '../../../secret.png', night: 'bg-night.png' }
    })
    expect(loadScenes(dir).scenes[0]!.backgrounds).toEqual({ night: 'pack://pack/scenes/shop/bg-night.png' })
  })

  it('없는 배경 키는 가까운 앞 키를 쓴다', () => {
    const scene = { backgrounds: { day: 'd', evening: 'e' } } as unknown as Scene
    expect([backgroundFor(scene, 'late'), backgroundFor(scene, 'night'), backgroundFor(scene, 'day')]).toEqual(['d', 'e', 'd'])
    expect(backgroundFor({ backgrounds: { night: 'n' } } as unknown as Scene, 'day')).toBe('n')
  })

  it('엔진에도 팩 폴더를 넘긴다', () => {
    const paths = { python: 'python', source: 'src', dataDir: 'data' }
    expect(engineLaunch(paths, { kind: 'echo' }, '1', PACK).args).toContain('--pack')
    expect(engineLaunch(paths, { kind: 'echo' }, '1').args).not.toContain('--pack')
  })
})

describe('장면 연출', () => {
  const set = (name: string) => ({ back: `${name}-b`, mid: `${name}-m`, front: `${name}-f` })
  it('깊이층도 없는 시간대는 가까운 앞 시간대를 쓴다', () => {
    const scene = { layers: { day: set('day'), night: set('night') } } as unknown as Scene
    expect(layersFor(scene, 'late')?.back).toBe('day-b')
    expect(layersFor(scene, 'evening')?.back).toBe('day-b')
    expect(layersFor(scene, 'night')?.back).toBe('night-b')
    expect(layersFor({ layers: {} } as unknown as Scene, 'day')).toBeUndefined()
  })
})

describe('방문 화면', () => {
  const state = (change: Partial<PlaceState>): PlaceState => ({ place: 'shop', open: true, locked: false, present: true,
    asleep: false, light: 'day', morning: false, label: '가게 보는 중', where: 'shop', ...change })

  it('시각 말', () => {
    expect(timeLabel(new Date(2026, 11, 15, 19, 12))).toBe('저녁 7:12')
    expect(timeLabel(new Date(2026, 11, 15, 0, 5))).toBe('새벽 12:05')
  })

  it('장소 카드의 상태', () => {
    expect(placeStatus(state({}), '지훈')).toEqual({ text: '지훈이 있어요', disabled: false })
    expect(placeStatus(state({ open: false }), '지훈')).toEqual({ text: '문 닫았어요', disabled: true })
    expect(placeStatus(state({ place: 'home', locked: true }), '지훈').disabled).toBe(true)
    expect(placeStatus(state({ place: 'home', present: false, where: 'shop' }), '지훈').text).toBe('지훈은 지금 가게에 있어요')
  })

  it('방문 요청은 앱 창만, 정해진 모양만', () => {
    expect(allowed(CHANNEL.visit, 'app')).toBe(true)
    expect(allowed(CHANNEL.visit, 'overlay')).toBe(false)
    const args = requests[CHANNEL.visit].args
    expect(args.safeParse({ op: 'enter', place: 'shop' }).success).toBe(true)
    expect(args.safeParse({ op: 'enter', place: 'out' }).success).toBe(false)
    expect(args.safeParse({ op: 'say', place: 'shop', text: ' ', messageId: crypto.randomUUID() }).success).toBe(false)
  })
})

describe('메시지 화면의 방문 묶음', () => {
  const at = (minute: number) => new Date(2026, 11, 15, 19, minute).toISOString()
  const events: EngineEvent[] = [
    { seq: 1, type: 'input.accepted', at: at(0), message_id: 'a', text: '이따 갈게', channel: 'messenger' },
    { seq: 2, type: 'proactive.sent', at: at(1), text: '왔어?', channel: 'visit', place: 'shop' },
    { seq: 3, type: 'input.accepted', at: at(2), message_id: 'b', text: '응', channel: 'visit', context: { place: 'shop' } },
    { seq: 4, type: 'proactive.sent', at: at(3), text: '또 와', channel: 'visit', place: 'shop' },
    { seq: 5, type: 'proactive.sent', at: at(30), text: '잘 갔어?', channel: 'messenger' },
  ]

  it('방문의 말은 접어 두고, 열면 보인다', () => {
    const rows = buildRows(toMessages(events), [], false)
    expect(rows.map((row) => row.kind)).toEqual(['date', 'message', 'bundle', 'message'])
    const bundle = rows[2]!
    expect(bundle).toMatchObject({ kind: 'bundle', place: 'shop', open: false, seqs: [2, 3, 4] })
    const open = buildRows(toMessages(events), [], false, new Set([bundle.key]))
    expect(open.map((row) => row.kind)).toEqual(['date', 'message', 'bundle', 'message', 'message', 'message', 'message'])
  })

  it('오래 떨어진 방문은 다른 묶음이다', () => {
    const later: EngineEvent = { seq: 6, type: 'proactive.sent', at: at(50), text: '왔어?', channel: 'visit', place: 'home' }
    const rows = buildRows(toMessages([...events, later]), [], false)
    expect(rows.filter((row) => row.kind === 'bundle')).toHaveLength(2)
  })
})

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SseParser } from '../../src/main/clients/sse'
import { allowed, requests } from '../../src/main/ipc/contract'
import { Logger } from '../../src/main/log/logger'
import { packUrl, resolvePackFile } from '../../src/main/pack/path'
import { Store } from '../../src/main/state/store'
import { CHANNEL, type Patch } from '../../src/shared/ipc'

describe('SseParser', () => {
  it('조각난 입력과 CRLF, keepalive를 처리한다', () => {
    const parser = new SseParser()
    expect(parser.feed(': keepalive\n\nid: 3\nevent: eve')).toEqual([])
    expect(parser.feed('nts\ndata: {"a":1}\r\n\r\n')).toEqual([{ event: 'events', id: '3', data: '{"a":1}' }])
    expect(parser.feed('event: reset\ndata: {}\n\n')).toEqual([{ event: 'reset', id: undefined, data: '{}' }])
  })
})

describe('pack 경로', () => {
  const root = resolve('/packs/test')

  it('팩 안의 허용 확장자만 돌려준다', () => {
    expect(resolvePackFile(root, packUrl('모델/a b.model3.json'))).toBe(join(root, '모델', 'a b.model3.json'))
  })

  it.each([
    'pack://pack/../secret.json',
    'pack://pack/a/%2e%2e/secret.json',
    'pack://pack/a%2f..%2fsecret.json',
    'pack://pack/a%5c..%5csecret.json',
    'pack://pack/C:/secret.json',
    'pack://other/a.json',
    'file:///a.json',
    'pack://pack/run.exe',
    'pack://pack/',
    'pack://pack/%E0%A4%A.json',
  ])('%s는 거부한다', (url) => {
    expect(resolvePackFile(root, url)).toBeNull()
  })
})

describe('IPC 계약', () => {
  it('창별 허용 채널', () => {
    expect(allowed(CHANNEL.convSend, 'ringing')).toBe(false)
    expect(allowed(CHANNEL.overlaySetIgnoreMouse, 'app')).toBe(false)
    expect(allowed(CHANNEL.overlaySetIgnoreMouse, 'overlay')).toBe(true)
    expect(allowed(CHANNEL.stateSnapshot, null)).toBe(false)
  })

  it('빈 글과 모르는 필드는 거부한다', () => {
    const { args } = requests[CHANNEL.convSend]
    const messageId = '00000000-0000-4000-8000-000000000000'
    expect(args.safeParse({ roomId: 'c:liria', text: '안녕', messageId }).success).toBe(true)
    for (const bad of [{ roomId: 'c:liria', text: '  ', messageId }, { roomId: 'c:liria', text: 'a', messageId, extra: 1 },
      { roomId: 'c:liria', text: 'a' }, { text: 'a', messageId }, {}, undefined]) {
      expect(args.safeParse(bad).success).toBe(false)
    }
  })
})

describe('서재 요청 계약', () => {
  const { args } = requests[CHANNEL.study]

  it('정해진 모양만 받는다', () => {
    expect(args.safeParse({ op: 'memory.list', roomId: 'c:liria' }).success).toBe(true)
    expect(args.safeParse({ op: 'engine.update', roomId: 'c:liria', changes: { proactive: { enabled: false } } }).success).toBe(true)
    expect(args.safeParse({ op: 'key.save', key: 'sk-test-not-real' }).success).toBe(true)
    for (const bad of [{ op: 'data.wipe' }, { op: 'key.save', key: 'has space in it' }, { op: 'engine.raw' },
      { op: 'engine.update', roomId: 'c:liria', changes: { proactive: { quiet_start: '25:00' } } },
      { op: 'memory.list' }, { op: 'memory.list', roomId: 'liria' }]) {
      expect(args.safeParse(bad).success).toBe(false)
    }
  })
})

describe('Store', () => {
  it('바뀐 키만 rev를 올려 알린다', () => {
    const patches: Patch[] = []
    const store = new Store((patch) => patches.push(patch))
    store.update('engine', { phase: 'stopped' })
    store.update('engine', { phase: 'ready' })
    expect(patches).toEqual([{ rev: 1, ops: [{ op: 'replace', path: '/engine',
      value: { phase: 'ready', memoryReady: false } }] }])
    expect(store.snapshot().rev).toBe(1)
  })
})

describe('Logger', () => {
  it('엔진 stderr의 원문 줄은 버리고 예외 종류만 남기며 오래된 파일을 지운다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'log-'))
    for (let day = 1; day <= 9; day += 1) writeFileSync(join(dir, `main-2026-01-0${day}.log`), '')
    const logger = new Logger(dir)
    logger.engineStderr('ValueError: 비밀 대화 표식')
    logger.engineStderr('Traceback: 비밀 대화 표식')
    logger.engineStderr('2026-12-14 20:00:00,000 companion_engine.server GET /v1/health 200')
    const files = readdirSync(dir).sort()
    expect(files).toHaveLength(8)
    const text = readFileSync(join(dir, files.at(-1)!), 'utf8')
    expect(text).toContain('ValueError')
    expect(text).toContain('/v1/health')
    expect(text).not.toContain('비밀')
    rmSync(dir, { recursive: true, force: true })
  })
})

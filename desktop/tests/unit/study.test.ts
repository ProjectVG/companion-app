import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsStore } from '../../src/main/settings/app-settings'
import { checkModel } from '../../src/main/settings/model-check'
import { SecretStore } from '../../src/main/settings/secrets'
import { withoutPrivate } from '../../src/main/study/diagnostics'
import { Study, type StudyDeps } from '../../src/main/study/study'
import { engineLaunch } from '../../src/main/supervisor/engine'

describe('서재 요청과 모델 연결', () => {
  let dir: string
  let settings: SettingsStore
  let secrets: SecretStore
  let deps: StudyDeps
  const control = vi.fn()
  const wipeAll = vi.fn()

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'study-'))
    settings = new SettingsStore(join(dir, 'app-settings.json'))
    secrets = new SecretStore(join(dir, 'secrets.bin'), {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (text) => Buffer.from(text).reverse(),
      decryptStringAsync: async (data) => ({ result: Buffer.from(data).reverse().toString(), shouldReEncrypt: false }),
    })
    control.mockReset()
    wipeAll.mockReset().mockResolvedValue({ ok: true, data: { type: 'shared.wiped' } })
    deps = { rooms: { hub: () => ({ control }), wipeAll, room: () => undefined, primary: { metrics: async () => null } } as unknown as StudyDeps['rooms'],
      roomIds: () => [], settings, secrets, appChanged: vi.fn(), wiped: vi.fn(), reconnect: vi.fn(),
      saveJson: vi.fn(), saveDiagnostics: vi.fn(), openDataFolder: vi.fn(), openReleases: vi.fn() }
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('키를 저장하면 다시 연결하고 응답에 키를 담지 않는다', async () => {
    const result = await new Study(deps).handle({ op: 'key.save', key: 'sk-test-not-real' })
    expect(result).toEqual({ ok: true, data: null })
    expect(deps.reconnect).toHaveBeenCalled()
    expect(await secrets.load()).toBe('sk-test-not-real')
  })

  it('전체 삭제는 모두 지우기를 부르고, 고르면 키와 첫 실행도 지운다', async () => {
    await secrets.save('sk-test-not-real')
    settings.update({ onboarded: true, draft: '쓰던 말' })
    await new Study(deps).handle({ op: 'data.wipe', clearKey: true })
    expect(wipeAll).toHaveBeenCalled()
    expect(deps.wiped).toHaveBeenCalled()
    expect(secrets.exists).toBe(false)
    expect(settings.current).toMatchObject({ onboarded: false, draft: '' })
  })

  it('전체 삭제가 실패하면 미뤄 둔 알림을 그대로 둔다', async () => {
    wipeAll.mockResolvedValue({ ok: false, error: { code: 'engine_unavailable' } })
    await new Study(deps).handle({ op: 'data.wipe', clearKey: false })
    expect(deps.wiped).not.toHaveBeenCalled()
  })

  it('연결 확인은 모델 조회 한 번이고 원인을 나눈다', async () => {
    const reply = (status: number) => vi.fn(async (_url: string | URL | Request) => new Response('{}', { status }))
    const request = reply(200)
    expect(await checkModel('k', 'm', request, 'http://127.0.0.1:9/v1')).toBe('ok')
    expect(String(request.mock.calls[0]![0])).toBe('http://127.0.0.1:9/v1/models/m')
    expect(await checkModel('k', 'm', reply(401))).toBe('auth_failed')
    expect(await checkModel('k', 'm', reply(404))).toBe('model_not_found')
    expect(await checkModel('k', 'm', vi.fn(async () => { throw new TypeError('offline') }))).toBe('network')
  })

  it('키는 명령줄이 아니라 환경 변수로 넘긴다', () => {
    const spec = engineLaunch({ python: 'py', source: 's', dataDir: 'd' },
      { kind: 'openai', model: 'm', apiKey: 'sk-test-not-real' }, '1')
    expect(spec.args.join(' ')).not.toContain('sk-test')
    expect(spec.args).toContain('--openai-model')
    expect(spec.env?.OPENAI_API_KEY).toBe('sk-test-not-real')
  })

  it('진단 내보내기 설정에는 쓰던 말이 없다', () => {
    settings.update({ draft: '비밀 표식', packDir: 'C:/Users/someone' })
    const exported = JSON.stringify(withoutPrivate(settings.current))
    expect(exported).not.toMatch(/비밀 표식|someone/)
  })
})

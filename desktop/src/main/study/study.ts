/** 서재와 첫 실행의 요청을 처리한다. electron 대화상자 같은 것은 밖에서 받는다. */
import type { AppError, Result, StudyRequest } from '../../shared/ipc'
import type { Rooms } from '../rooms/rooms'
import type { SettingsStore } from '../settings/app-settings'
import type { SecretStore } from '../settings/secrets'
import { checkModel } from '../settings/model-check'

export interface StudyDeps {
  rooms: Pick<Rooms, 'hub' | 'wipeAll' | 'room'> & { primary: Pick<Rooms['primary'], 'metrics'> }
  settings: SettingsStore
  secrets: SecretStore
  /** 앱 설정이 바뀌면 상태와 알림·테마에 반영한다. */
  appChanged(): void
  /** 전체 삭제 뒤. 메모리에 들고 있는 대화 글(미뤄 둔 알림)을 버린다. */
  wiped(): void
  /** 키나 모델이 바뀌면 엔진을 다시 띄운다. */
  reconnect(): void
  /** 지금 명단의 방. */
  roomIds(): string[]
  /** 저장 위치를 물어 data를 쓴다. 닫으면 false. */
  saveJson(name: string, data: unknown): Promise<boolean>
  saveDiagnostics(): Promise<boolean>
  openDataFolder(): Promise<void>
  /** 새 버전 확인(자동 업데이트는 서명 뒤에 켠다). */
  openReleases(): Promise<void>
  /** 열린 통화·방문·같이 있기를 끝낸다. 열려 있으면 엔진이 삭제를 거부한다. */
  endSessions?(): Promise<void>
  /** 첫 설정을 마쳤다. */
  onboarded?(): void
  /** 팩이 바뀌었다. */
  packChanged?(): void
  choosePath?(kind: 'file' | 'directory'): Promise<string | null>
  check?: typeof checkModel
}

const ok = <T>(data: T): Result<T> => ({ ok: true, data })

export class Study {
  constructor(private readonly deps: StudyDeps) {}

  async handle(request: StudyRequest): Promise<Result<unknown>> {
    const { rooms, settings, secrets } = this.deps
    /** 방의 요청. 방이 없으면 부르지 않는다. */
    const control = (roomId: string, body: Record<string, unknown>, expected: string) =>
      rooms.hub(roomId)?.control(body, expected) ?? Promise.resolve(failure('요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.'))
    switch (request.op) {
      case 'memory.list':
        return pick(await control(request.roomId, { type: 'memory.list' }, 'memory.list'), 'memories')
      case 'memory.add':
        return pick(await control(request.roomId, { type: 'memory.add', text: request.text, kind: request.kind },
          'memory.updated'), 'memory')
      case 'memory.correct':
        return pick(await control(request.roomId, { type: request.op, memory_id: request.memoryId, text: request.text },
          'memory.updated'), 'memory')
      case 'memory.archive':
      case 'memory.restore':
        return empty(await control(request.roomId, { type: request.op, memory_id: request.memoryId }, 'memory.updated'))
      case 'memory.deletePreview':
        return control(request.roomId, { type: 'memory.delete_preview', memory_id: request.memoryId }, 'memory.delete_preview')
      case 'memory.delete':
        return empty(await control(request.roomId, { type: request.op, memory_id: request.memoryId,
          redact_sources: request.redactSources }, 'memory.deleted'))
      case 'history.days':
        return pick(await control(request.roomId, { type: 'history.days' }, 'history.days'), 'days')
      case 'engine.settings':
        return control(request.roomId, { type: 'settings.get' }, 'settings.state')
      case 'engine.update':
        return control(request.roomId, { type: 'settings.update', changes: request.changes }, 'settings.state')
      case 'app.update': {
        const modelChanged = request.changes.model !== undefined && request.changes.model !== settings.current.model
        const firstRun = request.changes.onboarded === true && !settings.current.onboarded
        settings.update(request.changes)
        this.deps.appChanged()
        if (firstRun) this.deps.onboarded?.()
        if (modelChanged) this.deps.reconnect()
        return ok(null)
      }
      case 'key.save':
        try {
          await secrets.save(request.key)
        } catch {
          return failure('API 키를 저장하지 못했어요. 다시 시도해 주세요.')
        }
        this.deps.appChanged()
        this.deps.reconnect()
        return ok(null)
      case 'key.clear':
        secrets.clear()
        this.deps.appChanged()
        this.deps.reconnect()
        return ok(null)
      case 'model.check': {
        const key = await secrets.load()
        if (!key) return ok('auth_failed')
        return ok(await (this.deps.check ?? checkModel)(key, settings.current.model))
      }
      case 'data.export': {
        const day = new Date().toISOString().slice(0, 10)
        if (request.roomId !== undefined) {
          const result = await control(request.roomId, { type: 'data.export' }, 'data.export')
          if (!result.ok) return result
          return ok(await this.deps.saveJson(`companion-${request.roomId.slice(2)}-${day}.json`, result.data))
        }
        // 전체 내보내기는 캐릭터마다의 것을 한 파일에 담는다. 하나라도 읽지 못하면 저장하지 않는다.
        const characters: Record<string, unknown> = {}
        for (const roomId of this.deps.roomIds()) {
          if (!rooms.room(roomId)?.ok) continue
          const result = await control(roomId, { type: 'data.export' }, 'data.export')
          if (!result.ok) return result
          characters[roomId.slice(2)] = result.data
        }
        return ok(await this.deps.saveJson(`companion-data-${day}.json`, { characters }))
      }
      case 'data.wipe': {
        await this.deps.endSessions?.()
        const result = await rooms.wipeAll()
        if (!result.ok) return result
        this.deps.wiped()
        // 엔진의 캐릭터 이름은 기본값으로 돌아간다. 앱 이름은 처음부터 시작할 때만 되돌린다. 방 설정은 wipeAll이 비운다.
        settings.update({ draft: '', notifiedAt: '', characterName: '' })
        if (request.clearKey) {
          secrets.clear()
          settings.update({ onboarded: false, appName: null })
          this.deps.reconnect()
        }
        this.deps.appChanged()
        return ok(null)
      }
      case 'diagnostics.export':
        try {
          return ok(await this.deps.saveDiagnostics())
        } catch {
          return failure('진단 정보를 내보내지 못했어요. 다시 시도해 주세요.')
        }
      case 'pack.choose': {
        const dir = await this.deps.choosePath?.('directory')
        if (dir) {
          settings.update({ packDir: dir })
          this.deps.packChanged?.()
        }
        return ok(null)
      }
      case 'pack.clear':
        settings.update({ packDir: null })
        this.deps.packChanged?.()
        return ok(null)
      case 'voice.choosePython':
      case 'voice.chooseExtra':
      case 'voice.chooseModel':
      case 'voice.chooseStt': {
        const chosen = await this.deps.choosePath?.(request.op === 'voice.choosePython' ? 'file' : 'directory')
        if (chosen) {
          const key = request.op === 'voice.choosePython' ? 'voicePython'
            : request.op === 'voice.chooseExtra' ? 'voiceExtraPath'
              : request.op === 'voice.chooseStt' ? 'sttModelDir' : 'voiceModelDir'
          settings.update({ [key]: chosen })
          this.deps.appChanged()
        }
        return ok(null)
      }
      case 'releases.open':
        await this.deps.openReleases()
        return ok(null)
      case 'folder.open':
        await this.deps.openDataFolder()
        return ok(null)
    }
  }
}

const pick = (result: Result<Record<string, unknown>>, key: string): Result<unknown> =>
  result.ok ? ok(result.data[key]) : result
const empty = (result: Result<unknown>): Result<null> => (result.ok ? ok(null) : result)

function failure(userMessage: string): { ok: false; error: AppError } {
  return { ok: false, error: { code: 'internal', retryable: true, userMessage, action: 'retry' } }
}

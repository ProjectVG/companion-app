import { ipcMain } from 'electron'
import type { z } from 'zod'
import type { Features } from '../../shared/features'
import type { CallPrefs } from '../../shared/call'
import type { CallController } from '../call/controller'
import { CHANNEL, type AppError, type OverlayConfig, type Result } from '../../shared/ipc'
import type { Feed } from '../feed/feed'
import type { OverlayController } from '../overlay/controller'
import type { VoiceService } from '../voice/service'
import type { EventHub } from '../hub/events'
import type { Rooms } from '../rooms/rooms'
import type { Portraits } from '../images/portraits'
import { imageType, PICK_MAX_BYTES } from '../../shared/portrait'
import type { PhotoUpload } from '../../shared/photo'
import { characterOf, PRIMARY_ROOM } from '../../shared/rooms'
import { inCall } from '../../shared/call'
import type { ModelPreparer } from '../models/prepare'
import type { Study } from '../study/study'
import type { Visit } from '../visit/visit'
import type { SettingsStore } from '../settings/app-settings'
import type { Store } from '../state/store'
import type { WindowManager } from '../windows/manager'
import { allowed, requests, type RequestChannel } from './contract'

const refused: AppError = { code: 'internal', retryable: false, userMessage: '요청을 처리하지 못했어요.', action: 'none' }

type Args<C extends RequestChannel> = z.infer<(typeof requests)[C]['args']>

export function registerHandlers(deps: {
  portraits: Portraits
  /** 이미지 파일을 고르게 한다. 닫으면 null. */
  pickImage: () => Promise<{ size: number; read(): Buffer } | null>
  /** 화면이 줄인 채팅 사진을 검사해 그 캐릭터의 폴더에 둔다. 받을 수 없으면 false. */
  savePhoto: (characterId: string, photo: PhotoUpload) => boolean
  windows: WindowManager; store: Store; rooms: Rooms; models: ModelPreparer; settings: SettingsStore; study: Study; visit: Visit; restartEngine: () => void; feed: Feed
  /** 화면에 보이는 방. */
  view: (roomId: string | null) => void
  callList: () => Promise<Result<unknown>>
  openFolder: (characterId: string) => Promise<void>
  overlay: OverlayController; voice: VoiceService; calls: CallController; callPrefs: (change: Partial<CallPrefs>) => void; overlayConfig: () => OverlayConfig; openApp: () => void; overlayMenu: () => void
  engineSettingsChanged: () => void
  features: Features
}): void {
  const { windows, store, rooms } = deps

  /** 화면이 준 방 번호는 명단에 있어야 한다. */
  const inRoom = <T>(roomId: string, run: (hub: EventHub) => T) => {
    const hub = rooms.hub(roomId)
    return hub ? run(hub) : { ok: false as const, error: refused }
  }

  function handle<C extends RequestChannel>(channel: C, run: (args: Args<C>) => Result<unknown> | Promise<Result<unknown>>): void {
    ipcMain.handle(channel, async (event, raw) => {
      const parsed = requests[channel].args.safeParse(raw)
      if (!allowed(channel, windows.kindOf(event.sender)) || !parsed.success) return { ok: false, error: refused }
      try {
        return await run(parsed.data as Args<C>)
      } catch {
        return { ok: false, error: refused }
      }
    })
  }

  handle(CHANNEL.stateSnapshot, () => ({ ok: true, data: store.snapshot() }))
  handle(CHANNEL.convSend, ({ roomId, text, messageId, channel, photos }) => inRoom(roomId, (hub) => {
    // 엔진은 id만 받으므로 파일을 먼저 둔다. 접수되지 못한 파일은 다음 시작 때 엔진이 치운다.
    if (photos && !photos.every((photo) => deps.savePhoto(hub.characterId, photo))) {
      return { ok: false as const, error: { ...refused, userMessage: '사진을 저장하지 못했어요. 저장 공간을 확인해 주세요.' } }
    }
    return hub.send(text, messageId, channel,
      channel === 'overlay' ? deps.overlay.context()
        : channel === 'call' ? { session_id: deps.calls.state.sessionId } : undefined,
      photos?.map((photo) => photo.id))
  }))
  handle(CHANNEL.convPage, ({ roomId, limit, beforeAt }) => inRoom(roomId, (hub) => hub.page(limit, beforeAt)))
  handle(CHANNEL.convRetry, ({ roomId, turnId, attempt }) => inRoom(roomId, (hub) => hub.retry(turnId, attempt)))
  handle(CHANNEL.convSearch, ({ roomId, query }) => inRoom(roomId, (hub) => hub.search(query)))
  handle(CHANNEL.convDelete, ({ roomId, seq }) => inRoom(roomId, (hub) => hub.remove(seq)))
  handle(CHANNEL.convDraft, ({ roomId, text }) => {
    if (!rooms.has(roomId)) return { ok: false, error: refused }
    if (text !== undefined) deps.settings.room(roomId, { draft: text })
    return { ok: true, data: deps.settings.current.rooms[roomId]?.draft ?? '' }
  })
  handle(CHANNEL.rooms, async (request) => {
    if ('roomId' in request && !rooms.has(request.roomId)) return { ok: false, error: refused }
    // 통화 중인 친구는 지우거나 새로 시작하지 않는다(characters.md 7.1절).
    if ((request.op === 'remove' || request.op === 'reset') && inCall(deps.calls.state, request.roomId)) {
      return { ok: false, error: { ...refused, code: 'engine_rejected', detail: 'session_active',
        userMessage: '통화를 종료한 후 다시 시도해 주세요.' } }
    }
    const nothing = { ok: true, data: null } as const
    switch (request.op) {
      case 'open':
        rooms.open(request.roomId)
        return nothing
      case 'prefs':
        rooms.setPrefs(request.roomId, { ...(request.pinned === undefined ? {} : { pinned: request.pinned }),
          ...(request.muted === undefined ? {} : { muted: request.muted }) })
        return nothing
      case 'templates':
        return rooms.templates()
      case 'add': {
        const result = await rooms.add(request.template)
        if (result.ok) {
          deps.engineSettingsChanged()
          // 추가와 대화를 막지 않고 뒤에서 만든다.
          void deps.portraits.added(characterOf(result.data.roomId))
        }
        return result
      }
      case 'counts':
        return rooms.counts(request.roomId)
      case 'remove':
      case 'reset': {
        // 같이 있기가 열려 있으면 엔진이 지우지 않는다.
        if (request.roomId === PRIMARY_ROOM) await deps.overlay.end()
        if (request.op === 'remove') deps.portraits.forget(characterOf(request.roomId))
        const result = request.op === 'remove' ? await rooms.remove(request.roomId) : await rooms.reset(request.roomId)
        if (result.ok) deps.engineSettingsChanged()
        return result
      }
      case 'folder':
        await deps.openFolder(characterOf(request.roomId))
        return nothing
      case 'me':
        return rooms.myName()
      case 'setMe':
        return rooms.myName(request.name)
    }
  })
  const unfit = (userMessage: string) => ({ ok: false as const, error: { ...refused, userMessage } })
  handle(CHANNEL.portrait, async (request) => {
    if (request.op === 'pick') {
      const file = await deps.pickImage()
      if (!file) return { ok: true, data: null }
      if (file.size > PICK_MAX_BYTES) return unfit('이미지가 너무 커요. 10MB 이하 파일을 선택해 주세요.')
      const bytes = file.read()
      const type = imageType(bytes)
      if (!type) return unfit('PNG, JPEG, WebP 이미지만 선택할 수 있어요.')
      return { ok: true, data: { dataUrl: `data:${type};base64,${bytes.toString('base64')}` } }
    }
    if (!rooms.has(request.roomId)) return { ok: false, error: refused }
    const characterId = characterOf(request.roomId)
    if (request.op === 'save') {
      const bytes = Buffer.from(request.bytes)
      if (!imageType(bytes) || !deps.portraits.save(characterId, bytes)) return unfit('이미지를 저장하지 못했어요. 다른 파일을 선택해 주세요.')
    } else if (request.op === 'remove') deps.portraits.remove(characterId)
    // 결과는 상태로 간다. 만드는 동안 화면을 막지 않는다.
    else void deps.portraits.generate(characterId)
    return { ok: true, data: null }
  })
  handle(CHANNEL.study, async (request) => {
    if ('roomId' in request && request.roomId !== undefined && !rooms.has(request.roomId)) return { ok: false, error: refused }
    const result = await deps.study.handle(request)
    if ((request.op === 'engine.update' || request.op === 'data.wipe') && result.ok) deps.engineSettingsChanged()
    return result
  })
  handle(CHANNEL.visit, (request) =>
    // 장면 목록에는 프로필 얼굴이 들어 있어 놀러 가기를 감춰도 읽는다.
    deps.features.visit || request.op === 'scenes' ? deps.visit.handle(request) : { ok: false, error: refused })
  handle(CHANNEL.feed, (request) => deps.features.feed ? deps.feed.handle(request) : { ok: false, error: refused })
  handle(CHANNEL.convSeen, ({ roomId }) => {
    deps.view(roomId && rooms.has(roomId) ? roomId : null)
    return { ok: true, data: null }
  })
  handle(CHANNEL.engineRestart, () => {
    deps.restartEngine()
    return { ok: true, data: null }
  })
  handle(CHANNEL.modelsPrepare, () => {
    deps.models.start()
    return { ok: true, data: null }
  })
  handle(CHANNEL.modelsCancel, async () => {
    await deps.models.cancel()
    return { ok: true, data: null }
  })
  ipcMain.handle(CHANNEL.overlayConfig, (event) => {
    const kind = windows.kindOf(event.sender)
    if (!kind || !allowed(CHANNEL.overlayConfig, kind)) return { ok: false, error: refused }
    // 팩의 모델은 첫 캐릭터의 것이다. 다른 친구의 통화 화면은 사진 자리(첫 글자)로 둔다.
    const none = kind === 'call' && deps.calls.state.roomId !== PRIMARY_ROOM
    return { ok: true, data: none ? { modelUrl: null, avatarMap: null } : deps.overlayConfig() }
  })
  const done = (run: () => unknown): Result<null> => {
    run()
    return { ok: true, data: null }
  }
  handle(CHANNEL.overlayToggle, () => deps.features.together
    ? done(() => deps.overlay.toggle()) : { ok: false, error: refused })
  handle(CHANNEL.overlayHide, () => done(() => deps.overlay.hide()))
  handle(CHANNEL.overlayDrag, ({ phase }) => done(() => deps.overlay.drag(phase)))
  handle(CHANNEL.overlayScale, ({ scale }) => done(() => deps.overlay.setScale(scale)))
  handle(CHANNEL.overlayMenu, () => done(deps.overlayMenu))
  handle(CHANNEL.overlayInput, ({ open }) => done(() => deps.overlay.setTyping(open)))
  handle(CHANNEL.overlayOpenApp, () => done(deps.openApp))
  ipcMain.handle(CHANNEL.voiceSay, (event, raw) => {
    const parsed = requests[CHANNEL.voiceSay].args.safeParse(raw)
    const kind = windows.kindOf(event.sender)
    if (!kind || !allowed(CHANNEL.voiceSay, kind) || !parsed.success) return { ok: false, error: refused }
    const { streamId, text } = parsed.data
    // 만들어지는 대로 말을 시킨 창에 보낸다. 끝이나 실패는 audio:end로 알린다.
    void deps.voice.say(streamId, text, (pcm) => windows.send([kind], CHANNEL.audioChunk, { streamId, pcm }))
      .then((end) => windows.send([kind], CHANNEL.audioEnd, { streamId, ...end }))
    return { ok: true, data: null }
  })
  handle(CHANNEL.callDial, ({ roomId, video }) =>
    rooms.has(roomId) ? deps.calls.dial(roomId, video) : { ok: false, error: refused })
  handle(CHANNEL.callAnswer, ({ accept }) => deps.calls.answer(accept))
  handle(CHANNEL.callHangup, () => done(() => void deps.calls.hangup()))
  handle(CHANNEL.callListen, async ({ pcm, ...flags }) => {
    const { phase, sessionId } = deps.calls.state
    if (phase !== 'active') return { ok: false, error: refused }
    return { ok: true, data: await deps.voice.listen(sessionId, pcm, flags) }
  })
  handle(CHANNEL.callInterrupt, (spoken) => inRoom(deps.calls.state.roomId, (hub) => hub.interrupt(spoken)))
  handle(CHANNEL.callList, () => deps.callList())
  handle(CHANNEL.voiceDictate, async ({ pcm, end }) => ({
    ok: true, data: await deps.voice.listen('dictate', pcm, { speaking: false, headphones: true, ptt: true, end }),
  }))
  handle(CHANNEL.callPrefs, (change) => done(() => deps.callPrefs(change)))
  handle(CHANNEL.voiceStop, () => done(() => void deps.voice.cancel()))
  handle(CHANNEL.overlaySetIgnoreMouse, ({ ignore }) => {
    windows.get('overlay')?.setIgnoreMouseEvents(ignore, { forward: true })
    return { ok: true, data: null }
  })
}

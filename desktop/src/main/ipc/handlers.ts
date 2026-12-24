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
import type { ModelPreparer } from '../models/prepare'
import type { Study } from '../study/study'
import type { Visit } from '../visit/visit'
import type { SettingsStore } from '../settings/app-settings'
import type { Store } from '../state/store'
import type { WindowManager } from '../windows/manager'
import { allowed, requests, type RequestChannel } from './contract'

const refused: AppError = { code: 'internal', retryable: false, userMessage: '처리할 수 없는 요청이에요.', action: 'none' }

type Args<C extends RequestChannel> = z.infer<(typeof requests)[C]['args']>

export function registerHandlers(deps: {
  windows: WindowManager; store: Store; hub: EventHub; models: ModelPreparer; settings: SettingsStore; study: Study; visit: Visit; seen: () => void; restartEngine: () => void; feed: Feed
  overlay: OverlayController; voice: VoiceService; calls: CallController; callPrefs: (change: Partial<CallPrefs>) => void; overlayConfig: () => OverlayConfig; openApp: () => void; overlayMenu: () => void
  engineSettingsChanged: () => void
  features: Features
}): void {
  const { windows, store, hub } = deps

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
  handle(CHANNEL.convSend, ({ text, messageId, channel }) => hub.send(text, messageId, channel,
    channel === 'overlay' ? deps.overlay.context()
      : channel === 'call' ? { session_id: deps.calls.state.sessionId } : undefined))
  handle(CHANNEL.convPage, ({ limit, beforeAt }) => hub.page(limit, beforeAt))
  handle(CHANNEL.convRetry, ({ turnId, attempt }) => hub.retry(turnId, attempt))
  handle(CHANNEL.convSearch, ({ query }) => hub.search(query))
  handle(CHANNEL.convDelete, ({ seq }) => hub.remove(seq))
  handle(CHANNEL.convDraft, ({ text }) => {
    if (text !== undefined) deps.settings.update({ draft: text })
    return { ok: true, data: deps.settings.current.draft }
  })
  handle(CHANNEL.study, async (request) => {
    const result = await deps.study.handle(request)
    if ((request.op === 'engine.update' || request.op === 'data.wipe') && result.ok) deps.engineSettingsChanged()
    return result
  })
  handle(CHANNEL.visit, (request) =>
    // 장면 목록에는 프로필 얼굴이 들어 있어 놀러 가기를 감춰도 읽는다.
    deps.features.visit || request.op === 'scenes' ? deps.visit.handle(request) : { ok: false, error: refused })
  handle(CHANNEL.feed, (request) => deps.features.feed ? deps.feed.handle(request) : { ok: false, error: refused })
  handle(CHANNEL.convSeen, () => {
    hub.seen()
    deps.seen()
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
  handle(CHANNEL.overlayConfig, () => ({ ok: true, data: deps.overlayConfig() }))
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
  handle(CHANNEL.callDial, ({ video }) => deps.calls.dial(video))
  handle(CHANNEL.callAnswer, ({ accept }) => deps.calls.answer(accept))
  handle(CHANNEL.callHangup, () => done(() => void deps.calls.hangup()))
  handle(CHANNEL.callListen, async ({ pcm, ...flags }) => {
    const { phase, sessionId } = deps.calls.state
    if (phase !== 'active') return { ok: false, error: refused }
    return { ok: true, data: await deps.voice.listen(sessionId, pcm, flags) }
  })
  handle(CHANNEL.callInterrupt, (spoken) => hub.interrupt(spoken))
  handle(CHANNEL.callList, async () => {
    const result = await hub.control({ type: 'call.list', limit: 100 }, 'call.list')
    return result.ok ? { ok: true, data: result.data.calls } : result
  })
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

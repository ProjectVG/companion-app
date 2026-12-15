import { ipcMain } from 'electron'
import type { z } from 'zod'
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
  overlay: OverlayController; voice: VoiceService; overlayConfig: () => OverlayConfig; openApp: () => void; overlayMenu: () => void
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
  handle(CHANNEL.convSend, ({ text, messageId, channel }) =>
    hub.send(text, messageId, channel, channel === 'overlay' ? deps.overlay.context() : undefined))
  handle(CHANNEL.convPage, ({ limit, beforeAt }) => hub.page(limit, beforeAt))
  handle(CHANNEL.convRetry, ({ turnId, attempt }) => hub.retry(turnId, attempt))
  handle(CHANNEL.convSearch, ({ query }) => hub.search(query))
  handle(CHANNEL.convDelete, ({ seq }) => hub.remove(seq))
  handle(CHANNEL.convDraft, ({ text }) => {
    if (text !== undefined) deps.settings.update({ draft: text })
    return { ok: true, data: deps.settings.current.draft }
  })
  handle(CHANNEL.study, (request) => deps.study.handle(request))
  handle(CHANNEL.visit, (request) => deps.visit.handle(request))
  handle(CHANNEL.feed, (request) => deps.feed.handle(request))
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
  handle(CHANNEL.overlayToggle, () => done(() => deps.overlay.toggle()))
  handle(CHANNEL.overlayHide, () => done(() => deps.overlay.hide()))
  handle(CHANNEL.overlayDrag, ({ phase }) => done(() => deps.overlay.drag(phase)))
  handle(CHANNEL.overlayScale, ({ scale }) => done(() => deps.overlay.setScale(scale)))
  handle(CHANNEL.overlayMenu, () => done(deps.overlayMenu))
  handle(CHANNEL.overlayInput, ({ open }) => done(() => deps.overlay.setTyping(open)))
  handle(CHANNEL.overlayOpenApp, () => done(deps.openApp))
  handle(CHANNEL.voiceSay, ({ streamId, text }) => {
    // 만들어지는 대로 오버레이에 보낸다. 끝이나 실패는 audio:end로 알린다.
    void deps.voice.say(streamId, text, (pcm) => windows.send(['overlay'], CHANNEL.audioChunk, { streamId, pcm }))
      .then((end) => windows.send(['overlay'], CHANNEL.audioEnd, { streamId, ...end }))
    return { ok: true, data: null }
  })
  handle(CHANNEL.voiceStop, () => done(() => void deps.voice.cancel()))
  handle(CHANNEL.overlaySetIgnoreMouse, ({ ignore }) => {
    windows.get('overlay')?.setIgnoreMouseEvents(ignore, { forward: true })
    return { ok: true, data: null }
  })
}

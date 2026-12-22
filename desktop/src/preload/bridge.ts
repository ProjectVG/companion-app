import { ipcRenderer, type IpcRendererEvent } from 'electron'
import { CHANNEL, type CallApi, type ConvApi, type FeedApi, type ModelsApi, type OverlayApi, type StateApi, type StudyApi, type VoiceApi } from '../shared/ipc'
import type { VisitApi } from '../shared/visit'

function on<T>(channel: string, listener: (payload: T) => void): () => void {
  const wrapped = (_: IpcRendererEvent, payload: T) => listener(payload)
  ipcRenderer.on(channel, wrapped)
  return () => {
    ipcRenderer.removeListener(channel, wrapped)
  }
}

export const state: StateApi = {
  snapshot: () => ipcRenderer.invoke(CHANNEL.stateSnapshot),
  onPatch: (listener) => on(CHANNEL.statePatch, listener),
}

export const conv: ConvApi = {
  send: (text, messageId, channel) => ipcRenderer.invoke(CHANNEL.convSend, { text, messageId, channel }),
  page: (limit, beforeAt) => ipcRenderer.invoke(CHANNEL.convPage, { limit, beforeAt }),
  retry: (turnId, attempt) => ipcRenderer.invoke(CHANNEL.convRetry, { turnId, attempt }),
  search: (query) => ipcRenderer.invoke(CHANNEL.convSearch, { query }),
  remove: (seq) => ipcRenderer.invoke(CHANNEL.convDelete, { seq }),
  draft: (text) => ipcRenderer.invoke(CHANNEL.convDraft, { text }),
  seen: () => ipcRenderer.invoke(CHANNEL.convSeen),
  onEvents: (listener) => on(CHANNEL.convEvents, listener),
  onDelta: (listener) => on(CHANNEL.convDelta, listener),
}

export const models: ModelsApi = {
  restartEngine: () => ipcRenderer.invoke(CHANNEL.engineRestart),
  prepare: () => ipcRenderer.invoke(CHANNEL.modelsPrepare),
  cancel: () => ipcRenderer.invoke(CHANNEL.modelsCancel),
}

export const study: StudyApi = {
  request: (request) => ipcRenderer.invoke(CHANNEL.study, request),
}

export const visit: VisitApi = {
  request: (request) => ipcRenderer.invoke(CHANNEL.visit, request),
}

export const feed: FeedApi = {
  request: (request) => ipcRenderer.invoke(CHANNEL.feed, request),
}

export const overlay: OverlayApi = {
  config: () => ipcRenderer.invoke(CHANNEL.overlayConfig),
  setIgnoreMouse: (ignore) => ipcRenderer.invoke(CHANNEL.overlaySetIgnoreMouse, { ignore }),
  toggle: () => ipcRenderer.invoke(CHANNEL.overlayToggle),
  hide: () => ipcRenderer.invoke(CHANNEL.overlayHide),
  drag: (phase) => ipcRenderer.invoke(CHANNEL.overlayDrag, { phase }),
  setScale: (scale) => ipcRenderer.invoke(CHANNEL.overlayScale, { scale }),
  menu: () => ipcRenderer.invoke(CHANNEL.overlayMenu),
  input: (open) => ipcRenderer.invoke(CHANNEL.overlayInput, { open }),
  openApp: () => ipcRenderer.invoke(CHANNEL.overlayOpenApp),
  onCursor: (listener) => on(CHANNEL.overlayCursor, listener),
}

export const voice: VoiceApi = {
  say: (streamId, text) => ipcRenderer.invoke(CHANNEL.voiceSay, { streamId, text }),
  stop: () => ipcRenderer.invoke(CHANNEL.voiceStop),
  dictate: (pcm, end) => ipcRenderer.invoke(CHANNEL.voiceDictate, { pcm, end }),
  onChunk: (listener) => on(CHANNEL.audioChunk, listener),
  onEnd: (listener) => on(CHANNEL.audioEnd, listener),
}

export const call: CallApi = {
  dial: (video) => ipcRenderer.invoke(CHANNEL.callDial, { video }),
  answer: (accept) => ipcRenderer.invoke(CHANNEL.callAnswer, { accept }),
  hangup: () => ipcRenderer.invoke(CHANNEL.callHangup),
  listen: (pcm, flags) => ipcRenderer.invoke(CHANNEL.callListen, { pcm, ...flags }),
  list: () => ipcRenderer.invoke(CHANNEL.callList),
  interrupt: (spoken) => ipcRenderer.invoke(CHANNEL.callInterrupt, spoken),
  prefs: (change) => ipcRenderer.invoke(CHANNEL.callPrefs, change),
  config: () => ipcRenderer.invoke(CHANNEL.overlayConfig),
}

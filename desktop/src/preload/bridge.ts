import { ipcRenderer, type IpcRendererEvent } from 'electron'
import { CHANNEL, type ConvApi, type ModelsApi, type OverlayApi, type StateApi } from '../shared/ipc'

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
  send: (text) => ipcRenderer.invoke(CHANNEL.convSend, { text }),
  page: (limit) => ipcRenderer.invoke(CHANNEL.convPage, { limit }),
  onEvents: (listener) => on(CHANNEL.convEvents, listener),
  onDelta: (listener) => on(CHANNEL.convDelta, listener),
}

export const models: ModelsApi = {
  prepare: () => ipcRenderer.invoke(CHANNEL.modelsPrepare),
  cancel: () => ipcRenderer.invoke(CHANNEL.modelsCancel),
}

export const overlay: OverlayApi = {
  config: () => ipcRenderer.invoke(CHANNEL.overlayConfig),
  setIgnoreMouse: (ignore) => ipcRenderer.invoke(CHANNEL.overlaySetIgnoreMouse, { ignore }),
}

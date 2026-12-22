import { contextBridge } from 'electron'
import { state, conv, overlay, voice } from './bridge'

contextBridge.exposeInMainWorld('companion', { state, conv, overlay, voice })

import { contextBridge } from 'electron'
import { state, conv, voice, call } from './bridge'

contextBridge.exposeInMainWorld('companion', { state, conv, voice, call })

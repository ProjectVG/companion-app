import { contextBridge } from 'electron'
import { state, conv, overlay } from './bridge'

contextBridge.exposeInMainWorld('companion', { state, conv, overlay })

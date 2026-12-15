import { contextBridge } from 'electron'
import { state, call } from './bridge'

contextBridge.exposeInMainWorld('companion', { state, call })

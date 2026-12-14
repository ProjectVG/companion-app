import { contextBridge } from 'electron'
import { state, conv, models } from './bridge'

contextBridge.exposeInMainWorld('companion', { state, conv, models })

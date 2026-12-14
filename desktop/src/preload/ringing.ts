import { contextBridge } from 'electron'
import { state } from './bridge'

contextBridge.exposeInMainWorld('companion', { state })

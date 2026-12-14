import { contextBridge } from 'electron'
import { state, conv } from './bridge'

contextBridge.exposeInMainWorld('companion', { state, conv })

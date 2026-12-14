import { contextBridge } from 'electron'
import { state, conv, models, study } from './bridge'

contextBridge.exposeInMainWorld('companion', { state, conv, models, study })

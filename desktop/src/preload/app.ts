import { contextBridge } from 'electron'
import { state, conv, models, study, visit, feed } from './bridge'

contextBridge.exposeInMainWorld('companion', { state, conv, models, study, visit, feed })

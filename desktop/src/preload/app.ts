import { contextBridge } from 'electron'
import { call, state, conv, models, study, visit, feed, overlay } from './bridge'

contextBridge.exposeInMainWorld('companion', { call, state, conv, models, study, visit, feed, overlay })

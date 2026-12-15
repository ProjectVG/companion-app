import { contextBridge } from 'electron'
import { call, state, conv, models, study, feed, overlay } from './bridge'

contextBridge.exposeInMainWorld('companion', { call, state, conv, models, study, feed, overlay })

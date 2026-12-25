import { contextBridge } from 'electron'
import { call, state, conv, rooms, models, study, visit, feed, overlay, portrait } from './bridge'

contextBridge.exposeInMainWorld('companion', { call, state, conv, rooms, models, study, visit, feed, overlay, portrait })

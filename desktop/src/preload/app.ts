import { contextBridge } from 'electron'
import { state, conv, models, study, visit, feed, overlay } from './bridge'

contextBridge.exposeInMainWorld('companion', { state, conv, models, study, visit, feed, overlay })

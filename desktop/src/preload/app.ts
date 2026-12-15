import { contextBridge } from 'electron'
import { state, conv, models, study, feed, overlay } from './bridge'

contextBridge.exposeInMainWorld('companion', { state, conv, models, study, feed, overlay })

import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { StudioApi } from './api'

const call = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args)
const listen = (channel: string) => (fn: (...args: any[]) => void) => {
    const handler = (_: unknown, ...args: unknown[]) => fn(...args)
    ipcRenderer.on(channel, handler)
    return () => { ipcRenderer.off(channel, handler) }
}

const api = {
    ...Object.fromEntries(['chooseVideos', 'chooseVideoFolder', 'chooseImage', 'expand', 'chooseGpx', 'chooseFolder', 'scan', 'readText', 'proxy', 'motion', 'thumbnail', 'terrain', 'saveProject',
        'openProject', 'autosave', 'loadAutosave', 'listBackups', 'loadBackup', 'freeSpace', 'ask', 'savePresets', 'loadPresets', 'export', 'cancelExport', 'reveal'].map(name => [name, call(name)])),
    pathOf: (file: File) => webUtils.getPathForFile(file),
    onProxyProgress: listen('proxy-progress'),
    onExportProgress: listen('export-progress')
} as unknown as StudioApi

contextBridge.exposeInMainWorld('studio', api)

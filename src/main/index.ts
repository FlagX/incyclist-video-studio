import { createReadStream } from 'node:fs'
import { access, readFile, stat, statfs, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { app, BrowserWindow, dialog, ipcMain, protocol, session, shell } from 'electron'
import { Autosave, type Origin } from './autosave'
import { CancelledError, setFfmpegPath } from './ffmpeg'
import { exportCandidates, exportedFiles, type ExportJob } from './exporter'
import { createProxy, expandFolders, measureMotion, scanVideos } from './media'
import { previewPicture } from './picture'
import { terrainElevations } from './terrain'
import type { Question } from '../preload/api'

const binary = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
setFfmpegPath(app.isPackaged
    ? path.join(process.resourcesPath, 'ffmpeg', binary)
    : path.join(app.getAppPath(), 'node_modules', 'ffmpeg-static', binary))

protocol.registerSchemesAsPrivileged([{ scheme: 'media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }])

let window: BrowserWindow | undefined
let exporting: AbortController | undefined
/** the user interface can only play files that have been opened by the user */
const playable = new Set<string>()
const userFile = (...parts: string[]) => path.join(app.getPath('userData'), ...parts)
let autosaved: Autosave | undefined
const autosave = () => (autosaved ??= new Autosave(userFile()))
const exists = (file: string) => access(file).then(() => true, () => false)

const serveMedia = async (request: Request): Promise<Response> => {
    const file = decodeURIComponent(new URL(request.url).pathname.slice(1))
    if (!playable.has(file)) return new Response('forbidden', { status: 403 })
    const { size } = await stat(file)
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get('range') ?? '')
    const start = range ? Number(range[1]) : 0
    const end = Math.min(size - 1, range?.[2] ? Number(range[2]) : size - 1)
    if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } })
    const stream = createReadStream(file, { start, end })
    return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
        status: range ? 206 : 200,
        headers: {
            'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': String(end - start + 1),
            ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {})
        }
    })
}

const choose = async (options: Electron.OpenDialogOptions) => {
    const res = await dialog.showOpenDialog(window!, options)
    return res.canceled ? [] : res.filePaths
}

const VIDEO_FILTER = { name: 'Video', extensions: ['mp4', 'mov', 'MP4', 'MOV'] }
const PROJECT_FILTER = { name: 'Incyclist Video Studio', extensions: ['ivsproj'] }

const thumbnail = async (file: string, time: number) => `data:image/jpeg;base64,${(await previewPicture(file, time)).toString('base64')}`

const startExport = async (job: ExportJob) => {
    if (exporting) throw new Error('An export is already running')
    const files = job.items.flatMap(i => exportedFiles(i.base))
    const present = (await Promise.all(files.map(async f => await exists(path.join(job.dir, f)) ? f : ''))).filter(Boolean)
    if (present.length) {
        const german = app.getLocale().startsWith('de')
        const { response } = await dialog.showMessageBox(window!, {
            type: 'warning', cancelId: 1, defaultId: 1,
            message: german ? 'Vorhandene Dateien überschreiben?' : 'Overwrite existing files?', detail: present.join('\n'),
            buttons: german ? ['Überschreiben', 'Abbrechen'] : ['Overwrite', 'Cancel']
        })
        if (response !== 0) return undefined
    }
    exporting = new AbortController()
    try { return await exportCandidates(job, p => window?.webContents.send('export-progress', p), exporting.signal) }
    catch (err) {
        if (err instanceof CancelledError) return undefined
        throw err
    }
    finally { exporting = undefined; window?.setProgressBar(-1) }
}

const handlers: Record<string, (...args: any[]) => unknown> = {
    chooseVideos: () => choose({ properties: ['openFile', 'multiSelections'], filters: [VIDEO_FILTER] }),
    chooseVideoFolder: () => choose({ properties: ['openDirectory'] }),
    chooseImage: async () => (await choose({ properties: ['openFile'], filters: [{ name: 'JPG, PNG, WebP', extensions: ['jpg', 'jpeg', 'png', 'webp', 'JPG', 'JPEG', 'PNG', 'WEBP'] }] }))[0],
    expand: (paths: string[]) => expandFolders(paths),
    chooseGpx: async () => (await choose({ properties: ['openFile'], filters: [{ name: 'GPX', extensions: ['gpx', 'GPX'] }] }))[0],
    chooseFolder: async () => (await choose({ properties: ['openDirectory', 'createDirectory'] }))[0],
    scan: async (files: string[]) => {
        const res = await scanVideos(files)
        for (const c of res.recordings.flatMap(r => r.chapters)) { playable.add(c.path); if (c.lrv) playable.add(c.lrv) }
        return res
    },
    readText: (file: string) => {
        if (!/\.gpx$/i.test(file)) throw new Error('Not a GPX file')
        return readFile(file, 'utf8')
    },
    proxy: async (file: string, duration: number) => {
        const proxy = await createProxy(file, duration, userFile('proxies'), p => window?.webContents.send('proxy-progress', file, p))
        playable.add(proxy)
        return proxy
    },
    motion: (files: string[]) => measureMotion(files),
    thumbnail,
    terrain: (points: { t: number, lat: number, lng: number }[]) => terrainElevations(points, userFile('terrain')),
    saveProject: async (json: string, file?: string) => {
        const target = file ?? (await dialog.showSaveDialog(window!, { filters: [PROJECT_FILTER], defaultPath: 'ride.ivsproj' })).filePath
        if (!target) return undefined
        await writeFile(target, json)
        return target
    },
    openProject: async () => {
        const [file] = await choose({ properties: ['openFile'], filters: [PROJECT_FILTER] })
        return file ? { file, json: await readFile(file, 'utf8') } : undefined
    },
    autosave: (json: string, origin?: Origin) => autosave().save(json, origin),
    loadAutosave: () => autosave().load(),
    listBackups: () => autosave().list(),
    loadBackup: (name: string) => autosave().loadBackup(name),
    savePresets: (json: string) => writeFile(userFile('presets.json'), json),
    loadPresets: () => readFile(userFile('presets.json'), 'utf8').catch(() => undefined),
    freeSpace: async (dir: string) => { const { bavail, bsize } = await statfs(dir); return bavail * bsize },
    ask: async (q: Question) => (await dialog.showMessageBox(window!, { type: q.warning ? 'warning' : 'question', message: q.message, detail: q.detail, buttons: [q.yes, q.no], defaultId: q.warning ? 1 : 0, cancelId: 1 })).response === 0,
    export: startExport,
    cancelExport: () => exporting?.abort(),
    reveal: (file: string) => shell.showItemInFolder(file)
}

const createWindow = async () => {
    window = new BrowserWindow({
        width: 1500, height: 950, minWidth: 1100, minHeight: 700, backgroundColor: '#14181d', title: 'Incyclist Video Studio',
        webPreferences: { preload: path.join(import.meta.dirname, '../preload/index.cjs'), sandbox: true, contextIsolation: true }
    })
    window.removeMenu()
    window.webContents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith('https://')) void shell.openExternal(url)
        return { action: 'deny' }
    })
    window.webContents.on('will-navigate', e => e.preventDefault())
    window.on('close', e => {
        if (!exporting) return
        const german = app.getLocale().startsWith('de')
        const answer = dialog.showMessageBoxSync(window!, {
            type: 'question', cancelId: 1, defaultId: 1, message: german ? 'Der Export läuft noch. Trotzdem beenden?' : 'The export is still running. Quit anyway?',
            buttons: german ? ['Beenden', 'Weiter exportieren'] : ['Quit', 'Keep exporting']
        })
        if (answer === 0) exporting.abort()
        else e.preventDefault()
    })
    window.on('closed', () => { window = undefined })

    if (process.env.ELECTRON_RENDERER_URL) await window.loadURL(process.env.ELECTRON_RENDERER_URL)
    else await window.loadFile(path.join(import.meta.dirname, '../renderer/index.html'))
}

void app.whenReady().then(() => {
    protocol.handle('media', req => serveMedia(req).catch(() => new Response('not found', { status: 404 })))
    // the tile server of OpenStreetMap wants to know which application is asking
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['https://tile.openstreetmap.org/*'] }, (details, done) =>
        done({ requestHeaders: { ...details.requestHeaders, 'User-Agent': `IncyclistVideoStudio/${app.getVersion()}` } }))
    for (const [name, fn] of Object.entries(handlers)) ipcMain.handle(name, (_, ...args) => fn(...args))
    void createWindow()
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) void createWindow() })
})
app.on('window-all-closed', () => app.quit())

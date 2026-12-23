import { create } from 'zustand'
import { parseGpx } from '../../core/gpx'
import { createExportJob } from '../../core/job'
import { newId, suggestCuts, suggestSegments } from '../../core/suggest'
import { autoSync, type Placement, placeRecordings, type SyncMethod } from '../../core/sync'
import { buildTrack, type RideTrack, sampleTrack, type TerrainSample } from '../../core/track'
import { type Correction, type Cut, defaultProject, type Interval, type Project, type Recording, type Segment, type TrackPoint } from '../../core/types'
import type { ExportedRoute, ExportProgress } from '../../main/exporter'
import { mediaUrl, type StudioApi } from '../../preload/api'
import { t } from './i18n'

declare global { interface Window { studio: StudioApi } }

export type Tool = 'select' | 'move' | 'match'
export type Tab = 'files' | 'sync' | 'track' | 'cuts' | 'segments' | 'export'

interface State {
    project: Project
    file?: string
    recordings: Recording[]
    points: TrackPoint[]
    rideName: string
    terrain?: TerrainSample[]
    /** playable file and progress of its creation, by path of the original */
    media: Record<string, { url?: string, file?: string, progress: number, error?: string }>
    track?: RideTrack
    placements: Placement[]
    syncInfo?: { method: SyncMethod, confidence: number }
    time: number
    playing: boolean
    skipCuts: boolean
    selection?: Interval
    selectedId?: string
    view: Interval
    tab: Tab
    tool: Tool
    busy?: string
    messages: { id: string, text: string }[]
    exportProgress?: ExportProgress & { total: number }
    exported?: ExportedRoute[]
    undoStack: Project[]
    redoStack: Project[]
}

const initial = (): State => ({
    project: defaultProject(), recordings: [], points: [], rideName: '', media: {}, placements: [], time: 0, playing: false, skipCuts: true,
    view: { t0: 0, t1: 1 }, tab: 'files', tool: 'select', messages: [], undoStack: [], redoStack: [], file: undefined, terrain: undefined, track: undefined,
    syncInfo: undefined, selection: undefined, selectedId: undefined, busy: undefined, exportProgress: undefined, exported: undefined
})

export const useStudio = create<State>(initial)
const { getState: get, setState: set } = useStudio

const cleanError = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
export const notify = (text: string) => set(s => ({ messages: [...s.messages.slice(-3), { id: newId(), text }] }))
export const dismiss = (id: string) => set(s => ({ messages: s.messages.filter(m => m.id !== id) }))

const guarded = async <T>(busy: string | undefined, fn: () => Promise<T>): Promise<T | undefined> => {
    if (busy) set({ busy })
    try { return await fn() }
    catch (err) { notify(cleanError(err)); return undefined }
    finally { if (busy) set({ busy: undefined }) }
}

// ---- derived data -------------------------------------------------------------------------------------------

const TRACK_KEYS = ['track', 'corrections'] as const

const refresh = (previous?: Project) => {
    const { project, points, terrain, recordings, track } = get()
    const trackChanged = !previous || TRACK_KEYS.some(k => previous[k] !== project[k])
    set({
        track: trackChanged ? (points.length > 1 ? buildTrack(points, project.track, project.corrections, terrain) : undefined) : track,
        placements: placeRecordings(recordings, project.sync)
    })
}

/** Range that is worth looking at: the ride, or only the videos as long as there is no ride */
export const fullRange = (): Interval => {
    const { track, placements } = get()
    if (track) return { t0: track.t0, t1: track.t1 }
    if (placements.length) return { t0: placements[0].t0, t1: Math.max(...placements.map(p => p.t1)) }
    return { t0: 0, t1: 1 }
}

// ---- changes of the project, with undo ----------------------------------------------------------------------

let lastGroup: string | undefined
let autosaveTimer: ReturnType<typeof setTimeout> | undefined

/** `group`: consecutive changes with the same name (dragging, sliders) are undone in one step */
export const edit = (change: Partial<Project>, group?: string) => {
    const before = get().project
    const merged = group !== undefined && group === lastGroup
    lastGroup = group
    set(s => ({ project: { ...before, ...change }, undoStack: merged ? s.undoStack : [...s.undoStack.slice(-99), before], redoStack: [], exported: undefined }))
    refresh(before)
    clearTimeout(autosaveTimer)
    autosaveTimer = setTimeout(() => void window.studio.autosave(JSON.stringify(get().project)), 1500)
}
export const endGroup = () => { lastGroup = undefined }

const step = (from: 'undoStack' | 'redoStack', to: 'undoStack' | 'redoStack') => {
    const { project } = get(), target = get()[from].at(-1)
    if (!target) return
    lastGroup = undefined
    // the list of files is not part of undo
    const next = { ...target, videoFiles: project.videoFiles, gpxFile: project.gpxFile }
    set(s => ({ project: next, selectedId: undefined, exported: undefined, [from]: s[from].slice(0, -1), [to]: [...s[to], project] }))
    refresh(project)
}
export const undo = () => step('undoStack', 'redoStack')
export const redo = () => step('redoStack', 'undoStack')

// ---- time and view ------------------------------------------------------------------------------------------

export const seek = (time: number, show = false) => {
    const full = fullRange()
    time = Math.min(full.t1, Math.max(full.t0, time))
    const { view } = get()
    set({ time })
    if (show && (time < view.t0 || time > view.t1)) {
        const half = (view.t1 - view.t0) / 2
        setView({ t0: time - half, t1: time + half })
    }
}

export const setView = ({ t0, t1 }: Interval) => {
    const full = fullRange(), length = Math.min(full.t1 - full.t0, Math.max(10, t1 - t0))
    const start = Math.min(full.t1 - length, Math.max(full.t0, t0 + (t1 - t0 - length) / 2))
    set({ view: { t0: start, t1: start + length } })
}

// ---- files --------------------------------------------------------------------------------------------------

/** seconds that local time is ahead of UTC at that date */
const timeZone = (created: number) => -new Date(created * 1000).getTimezoneOffset() * 60

let motionRun = 0

const prepareMedia = async (recordings: Recording[]) => {
    const run = ++motionRun
    for (const rec of recordings) {
        for (const c of rec.chapters) {
            if (get().media[c.path]?.file) continue
            const update = (m: Partial<State['media'][string]>) => set(s => ({ media: { ...s.media, [c.path]: { ...s.media[c.path], progress: 0, ...m } } }))
            if (c.lrv) { update({ file: c.lrv, url: mediaUrl(c.lrv), progress: 1 }); continue }
            // H.264 can be played directly until the faster file is ready
            update({ url: c.codec === 'avc1' ? mediaUrl(c.path) : undefined })
            try {
                const file = await window.studio.proxy(c.path, c.duration)
                update({ file, url: mediaUrl(file), progress: 1 })
            }
            catch (err) { update({ url: c.codec === 'avc1' ? mediaUrl(c.path) : undefined, error: cleanError(err), progress: 1 }) }
            if (run !== motionRun) return
        }
    }
    const { recordings: current } = get()
    // the motion is only needed for the synchronisation if the camera has no GPS
    if (current.some(r => r.gpsStart !== undefined)) return
    for (const rec of current.filter(r => !r.motion)) {
        const motion = await window.studio.motion(rec.chapters.map(c => get().media[c.path]?.file ?? c.path)).catch(() => undefined)
        if (run !== motionRun) return
        if (motion) set(s => ({ recordings: s.recordings.map(r => r.id === rec.id ? { ...r, motion } : r) }))
    }
}

/** Synchronises and, for a new project, makes the first suggestions */
const firstRun = () => {
    const { project, track, recordings } = get()
    if (!track || !recordings.length || project.segments.length || project.cuts.length) return
    synchronise()
    const { syncInfo } = get()
    if (syncInfo && syncInfo.method !== 'none') suggestAll()
    set({ view: fullRange(), time: get().placements[0]?.t0 ?? track.t0, undoStack: [] })
}

const loadVideos = async (files: string[]) => {
    const { recordings, errors } = await window.studio.scan(files)
    errors.forEach(e => notify(`${e.file.split(/[\\/]/).at(-1)}: ${e.message}`))
    set(s => ({
        recordings: recordings.map(r => ({ ...r, motion: r.motion ?? s.recordings.find(o => o.id === r.id && o.duration === r.duration)?.motion })),
        project: { ...s.project, videoFiles: recordings.flatMap(r => r.chapters.map(c => c.path)) }
    }))
    refresh(get().project)
}

const loadGpx = async (file: string) => {
    const gpx = parseGpx(await window.studio.readText(file))
    set(s => ({ points: gpx.points, terrain: undefined, rideName: gpx.name ?? file.split(/[\\/]/).at(-1)!.replace(/\.gpx$/i, ''), project: { ...s.project, gpxFile: file } }))
    refresh()
}

const afterLoad = async () => {
    set({ view: fullRange(), time: get().placements[0]?.t0 ?? fullRange().t0 })
    const { recordings } = get()
    const hasSignal = recordings.some(r => r.gpsStart !== undefined || r.motion)
    if (hasSignal) firstRun()
    await prepareMedia(recordings)
    if (!hasSignal) firstRun()
}

export const addFiles = async (files: string[]) => {
    const gpx = files.find(f => /\.gpx$/i.test(f)), videos = files.filter(f => /\.(mp4|mov)$/i.test(f))
    if (!gpx && !videos.length) return
    const ok = await guarded(t('Dateien werden gelesen …', 'Reading files …'), async () => {
        if (gpx) await loadGpx(gpx)
        if (videos.length) await loadVideos([...get().project.videoFiles, ...videos])
        return true
    })
    if (ok) await afterLoad()
}

export const removeRecording = (id: string) => {
    set(s => {
        const recordings = s.recordings.filter(r => r.id !== id)
        return { recordings, project: { ...s.project, videoFiles: recordings.flatMap(r => r.chapters.map(c => c.path)) } }
    })
    refresh(get().project)
}

// ---- synchronisation and suggestions ------------------------------------------------------------------------

export const synchronise = () => {
    const { recordings, track } = get()
    if (!track || !recordings.length) return
    const { sync, method, confidence } = autoSync(recordings, track, timeZone)
    edit({ sync })
    set({ syncInfo: { method, confidence } })
}

export const suggestAll = () => { suggestNewCuts(); suggestNewSegments() }

export const suggestNewCuts = () => {
    const { track, placements, project } = get()
    if (!track) return
    edit({ cuts: [...project.cuts.filter(c => c.source === 'manual'), ...suggestCuts(track, placements, project.stops)].sort((a, b) => a.t0 - b.t0) })
}

export const suggestNewSegments = () => {
    const { track, placements, project, rideName } = get()
    if (track) edit({ segments: suggestSegments(track, placements, project.cuts, rideName || t('Fahrt', 'Ride')) })
}

const byTime = (a: Interval, b: Interval) => a.t0 - b.t0

export const addCut = ({ t0, t1 }: Interval) => {
    const cut: Cut = { id: newId(), t0, t1, source: 'manual', enabled: true }
    edit({ cuts: [...get().project.cuts, cut].sort(byTime) })
    set({ selection: undefined, selectedId: cut.id })
}
export const addSegment = ({ t0, t1 }: Interval) => {
    const { project, rideName } = get()
    const segment: Segment = { id: newId(), name: `${rideName || t('Fahrt', 'Ride')} ${project.segments.length + 1}`, t0, t1, previewT: t0 + Math.min(10, (t1 - t0) / 2), enabled: true }
    edit({ segments: [...project.segments, segment].sort(byTime) })
    set({ selection: undefined, selectedId: segment.id, tab: 'segments' })
}
export const updateCut = (id: string, change: Partial<Cut>, group?: string) =>
    edit({ cuts: get().project.cuts.map(c => c.id === id ? { ...c, ...change } : c) }, group)
export const updateSegment = (id: string, change: Partial<Segment>, group?: string) =>
    edit({ segments: get().project.segments.map(s => s.id === id ? { ...s, ...change } : s) }, group)
export const removeItem = (id: string) => {
    const { cuts, segments, corrections } = get().project
    if (cuts.some(c => c.id === id)) edit({ cuts: cuts.filter(c => c.id !== id) })
    else if (segments.some(s => s.id === id)) edit({ segments: segments.filter(s => s.id !== id) })
    else if (corrections.some(c => c.id === id)) edit({ corrections: corrections.filter(c => c.id !== id) })
    set({ selectedId: undefined })
}
export const splitSegment = () => {
    const { project, time } = get()
    const s = project.segments.find(s => s.t0 + 5 < time && s.t1 - 5 > time)
    if (!s) return
    const second: Segment = { ...s, id: newId(), name: `${s.name} b`, t0: time, previewT: Math.max(s.previewT, time + 1) }
    edit({ segments: project.segments.flatMap(x => x.id === s.id ? [{ ...s, t1: time, previewT: Math.min(s.previewT, time - 1) }, second] : [x]) })
}

type NewCorrection = Correction extends infer C ? C extends Correction ? Omit<C, 'id'> : never : never
export const addCorrection = (c: NewCorrection) =>
    edit({ corrections: [...get().project.corrections, { ...c, id: newId() } as Correction] })

/** the picture that is visible now was taken at `rideTime` */
export const matchTime = (rideTime: number) => {
    const { project: { sync }, time } = get()
    edit({ sync: { ...sync, nudge: Math.round((sync.nudge + rideTime - time) * 10) / 10 } })
    set({ tool: 'select', time: rideTime, syncInfo: undefined })
}

export const loadTerrain = async () => {
    const { track } = get()
    if (!track) return false
    const terrain = await guarded(t('Geländehöhen werden geladen …', 'Loading terrain elevations …'), () => {
        const points: { t: number, lat: number, lng: number }[] = []
        let last = -Infinity
        for (let i = 0; i < track.dist.length; i++) {
            if (track.dist[i] - last < 10) continue
            last = track.dist[i]
            points.push({ t: track.t0 + i, lat: track.lat[i], lng: track.lng[i] })
        }
        return window.studio.terrain(points)
    })
    if (!terrain) return false
    set({ terrain })
    return true
}

// ---- project files ------------------------------------------------------------------------------------------

const loadProject = async (json: string, file?: string) => {
    const saved = JSON.parse(json) as Project
    if (saved.version !== 1 || !Array.isArray(saved.videoFiles)) throw new Error(t('Keine gültige Projektdatei', 'Not a valid project file'))
    const base = defaultProject()
    const project: Project = { ...base, ...saved, exportSettings: { ...base.exportSettings, ...saved.exportSettings } }
    motionRun++
    set({ ...initial(), project, file, busy: get().busy })
    if (project.gpxFile) await loadGpx(project.gpxFile)
    if (project.track.eleSource !== 'recorded' && get().track && await loadTerrain()) refresh()
    if (project.videoFiles.length) await loadVideos(project.videoFiles)
}
export const openProject = async () => {
    const res = await guarded(undefined, () => window.studio.openProject())
    if (res && await guarded(t('Projekt wird geladen …', 'Loading project …'), async () => { await loadProject(res.json, res.file); return true })) await afterLoad()
}
export const restoreAutosave = async (json: string) => {
    if (await guarded(t('Projekt wird geladen …', 'Loading project …'), async () => { await loadProject(json); return true })) await afterLoad()
}
export const saveProject = () => guarded(undefined, async () => {
    const file = await window.studio.saveProject(JSON.stringify(get().project, null, 2), get().file)
    if (file) set({ file })
})

export const runExport = () => guarded(undefined, async () => {
    const { project, placements, track } = get()
    if (!track) return
    const dir = await window.studio.chooseFolder()
    if (!dir) return
    const job = createExportJob(project, placements, track, dir)
    set({ exportProgress: { segment: 0, step: 'video', progress: 0, total: job.segments.length }, exported: undefined, playing: false })
    try {
        const exported = await window.studio.export(job)
        set({ exported })
    }
    finally { set({ exportProgress: undefined }) }
})

export const listenToMain = () => {
    const offs = [
        window.studio.onProxyProgress((file, progress) => set(s => ({ media: { ...s.media, [file]: { ...s.media[file], progress } } }))),
        window.studio.onExportProgress(p => set(s => s.exportProgress ? { exportProgress: { ...p, total: s.exportProgress.total } } : {}))
    ]
    return () => offs.forEach(off => off())
}

export const currentSample = (track: RideTrack | undefined, time: number) => track ? sampleTrack(track, time) : undefined

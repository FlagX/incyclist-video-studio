import { iso1A2Code } from '@rapideditor/country-coder'
import { create } from 'zustand'
import { parseGpx } from '../../core/gpx'
import { createExportJob } from '../../core/job'
import { type Issue, reopen, solve } from '../../core/issues'
import { type Preset, readPresets, sameSettings, STANDARD } from '../../core/presets'
import { estimateSize, neededSpace, sumSizes } from '../../core/size'
import { chain, mergeCuts, newCandidate, newId, replaceSuggestions, suggestCandidates, suggestCuts } from '../../core/suggest'
import { autoSync, isCertain, type Placement, placeRecordings, type SyncMethod, withReference } from '../../core/sync'
import { buildTrack, markClimb, type RideTrack, sampleTrack, type TerrainSample } from '../../core/track'
import { type Candidate, type Correction, type Cut, defaultProject, type ExportSettings, type Interval, type NewCorrection, type Project, readProject, type Recording, type Solution, type TrackPoint } from '../../core/types'
import type { Backup, Origin } from '../../main/autosave'
import type { ExportedRoute, ExportJob, ExportProgress } from '../../main/exporter'
import { mediaUrl, type StudioApi } from '../../preload/api'
import { duration, fileSize, num, sizeRange, t } from './i18n'

declare global { interface Window { studio: StudioApi } }

export type Tool = 'select' | 'move' | 'match'
export type Tab = 'files' | 'sync' | 'candidates'
/** what is done with the open candidate */
export type Step = 'range' | 'stops' | 'tasks' | 'track' | 'meta' | 'test'

export interface MenuItem { label: string, hint?: string, disabled?: boolean, run: () => void }
export interface Message { id: string, text: string, good?: boolean, action?: { label: string, run: () => void } }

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
    /** `moved`: seconds by which the first recording was shifted by the last synchronisation */
    syncInfo?: { method: SyncMethod | 'reference', confidence: number, moved?: number }
    /** recordings whose motion is still unknown, although the synchronisation needs it */
    analysing: number
    time: number
    playing: boolean
    skipCuts: boolean
    selection?: Interval
    selectedId?: string
    /** entry of the task list */
    issueId?: string
    view: Interval
    tab: Tab
    step: Step
    /** the candidate that is being edited */
    activeId?: string
    tool: Tool
    speed: number
    busy?: string
    messages: Message[]
    menu?: { x: number, y: number, title: string, items: MenuItem[] }
    /** ride time at which the user has started a new video that has no end yet */
    started?: number
    /** the autosaved project, and earlier ones: offered as long as nothing is loaded */
    unfinished?: string
    backups: Backup[]
    /** `since`: start of the export, ms */
    exportProgress?: ExportProgress & { total: number, since: number }
    /** by id of the candidate */
    exported: Record<string, ExportedRoute>
    /** export settings of the user, for all projects */
    presets: Preset[]
    defaultPreset?: string
    undoStack: Project[]
    redoStack: Project[]
}

const initial = (): State => ({
    project: defaultProject(), recordings: [], points: [], rideName: '', media: {}, placements: [], time: 0, playing: false, skipCuts: true,
    view: { t0: 0, t1: 1 }, tab: 'files', step: 'range', activeId: undefined, tool: 'select', speed: 1, analysing: 0, messages: [], undoStack: [], redoStack: [], file: undefined, terrain: undefined, track: undefined,
    syncInfo: undefined, selection: undefined, selectedId: undefined, busy: undefined, exportProgress: undefined, exported: {}, issueId: undefined, presets: [], defaultPreset: undefined, menu: undefined, started: undefined, unfinished: undefined, backups: []
})

export const useStudio = create<State>(initial)
const { getState: get, setState: set } = useStudio

const cleanError = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
export const notify = (text: string, good = false, action?: Message['action']) => {
    const id = newId()
    set(s => ({ messages: [...s.messages.slice(-3), { id, text, good, action }] }))
    if (good) setTimeout(() => dismiss(id), action ? 10_000 : 5000)
}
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

/** Where the clock starts: with the open candidate, otherwise with the ride */
export const timeZero = () => (get().tab === 'candidates' ? activeCandidate()?.t0 : undefined) ?? fullRange().t0
export const sinceZero = (time: number) => { const s = Math.round(time - timeZero()); return s < 0 ? `−${duration(-s)}` : duration(s) }

/** What the timeline shows: the whole ride, or only the open candidate. In the step where its edges are moved there is some space around it. */
export const viewRange = (): Interval => {
    const full = fullRange(), { tab, step } = get(), c = tab === 'candidates' ? activeCandidate() : undefined
    if (!c) return full
    const margin = step === 'range' ? Math.max(60, (c.t1 - c.t0) * 0.1) : 0
    return { t0: Math.max(full.t0, c.t0 - margin), t1: Math.min(full.t1, c.t1 + margin) }
}

// ---- changes of the project, with undo ----------------------------------------------------------------------

let lastGroup: string | undefined
let autosaveTimer: ReturnType<typeof setTimeout> | undefined
/** set as long as the autosave still contains another project, which is kept as backup then */
let autosaveOrigin: Origin | undefined = {}
/** changes that are made by themselves after loading: no reason to replace the unfinished project of the user */
let automatic = false

const writeAutosave = async () => {
    clearTimeout(autosaveTimer)
    autosaveTimer = undefined
    const origin = autosaveOrigin
    autosaveOrigin = undefined
    try { await window.studio.autosave(JSON.stringify(get().project), origin) }
    catch (err) { autosaveOrigin ??= origin; notify(`${t('Das Projekt konnte nicht gesichert werden', 'The project could not be autosaved')}: ${cleanError(err)}`) }
}

/** `group`: consecutive changes with the same name (dragging, sliders) are undone in one step */
export const edit = (change: Partial<Project>, group?: string) => {
    const before = get().project
    const merged = group !== undefined && group === lastGroup
    lastGroup = group
    set(s => ({ project: { ...before, ...change }, undoStack: merged ? s.undoStack : [...s.undoStack.slice(-99), before], redoStack: [], exported: {} }))
    refresh(before)
    if (automatic && autosaveOrigin) return
    clearTimeout(autosaveTimer)
    autosaveTimer = setTimeout(() => void writeAutosave(), 1500)
}
export const endGroup = () => { lastGroup = undefined }

const step = (from: 'undoStack' | 'redoStack', to: 'undoStack' | 'redoStack') => {
    const { project } = get(), target = get()[from].at(-1)
    if (!target) return
    lastGroup = undefined
    // the list of files is not part of undo
    const next = { ...target, videoFiles: project.videoFiles, gpxFile: project.gpxFile }
    set(s => ({ project: next, selectedId: undefined, exported: {}, [from]: s[from].slice(0, -1), [to]: [...s[to], project] }))
    refresh(project)
    if (!next.candidates.some(c => c.id === get().activeId)) set({ activeId: undefined })
    setView(get().view)
}
export const undo = () => step('undoStack', 'redoStack')
export const redo = () => step('redoStack', 'undoStack')

// ---- time and view ------------------------------------------------------------------------------------------

export const seek = (time: number, show = false) => {
    const limits = viewRange()
    time = Math.min(limits.t1, Math.max(limits.t0, time))
    const { view } = get()
    set({ time })
    if (show && (time < view.t0 || time > view.t1)) {
        const half = (view.t1 - view.t0) / 2
        setView({ t0: time - half, t1: time + half })
    }
}

export const setView = ({ t0, t1 }: Interval) => {
    const full = viewRange(), length = Math.min(full.t1 - full.t0, Math.max(10, t1 - t0))
    const start = Math.min(full.t1 - length, Math.max(full.t0, t0 + (t1 - t0 - length) / 2))
    set({ view: { t0: start, t1: start + length } })
}

// ---- files --------------------------------------------------------------------------------------------------

/** seconds that local time is ahead of UTC at that date */
const timeZone = (created: number) => -new Date(created * 1000).getTimezoneOffset() * 60

/** new files: the synchronisation has to run again as soon as everything is known */
let needsSync = false
/** the last result of the automatic matching: it contains a shift as well, which is not a decision of the user */
let automaticSync: Project['sync'] | undefined

const usesCameraGps = () => {
    const { recordings, track } = get()
    return recordings.some(r => r.gpsStart !== undefined && (!track || (r.gpsStart < track.t1 && r.gpsStart + r.duration > track.t0)))
}

/** changes with every project: what is still running for the previous one must not touch the new one */
let session = 0
let preparing: Promise<void> | undefined
/** Creates the preview videos and measures the motion, one after the other. Files that are added meanwhile are included. */
const prepareMedia = () => {
    if (preparing) return preparing
    const job = prepareAll().finally(() => { if (preparing === job) preparing = undefined })
    return preparing = job
}
const prepareAll = async () => {
    const mine = session
    for (;;) {
        const { recordings, media } = get()
        const isReady = (path: string) => media[path]?.progress === 1
        const withMotion = !usesCameraGps()
        set({ analysing: withMotion ? recordings.filter(r => !r.motion).length : 0 })
        const rec = recordings.find(r => r.chapters.some(c => !isReady(c.path)) || (withMotion && !r.motion))
        if (!rec) break

        const chapter = rec.chapters.find(c => !isReady(c.path))
        if (chapter) {
            await prepareChapter(chapter)
            if (mine !== session) return
        }
        else {
            const motion = await window.studio.motion(rec.chapters.map(c => get().media[c.path]?.file ?? c.path)).catch(() => ({ source: 'image' as const, values: [] }))
            if (mine !== session) return
            set(s => ({ recordings: s.recordings.map(r => r.id === rec.id ? { ...r, motion } : r) }))
            refresh(get().project)
        }
    }
    firstRun()
}
const prepareChapter = async (c: Recording['chapters'][number]) => {
    const mine = session
    const update = (m: Partial<State['media'][string]>) => mine === session && set(s => ({ media: { ...s.media, [c.path]: { ...s.media[c.path], progress: 0, ...m } } }))
    if (c.lrv) { update({ file: c.lrv, url: mediaUrl(c.lrv), progress: 1 }); return }
    // H.264 can be played directly until the faster file is ready
    update({ url: c.codec === 'avc1' ? mediaUrl(c.path) : undefined })
    try {
        const file = await window.studio.proxy(c.path, c.duration)
        update({ file, url: mediaUrl(file), progress: 1 })
    }
    catch (err) { update({ url: c.codec === 'avc1' ? mediaUrl(c.path) : undefined, error: cleanError(err), progress: 1 }) }
}

/** Synchronises after files were added, unless the user has done that already, and makes suggestions for a new project */
const firstRun = () => {
    automatic = true
    try { prepareProject() }
    finally { automatic = false }
}
const prepareProject = () => {
    const { project: { sync }, track, recordings, analysing } = get()
    if (!needsSync || !track || !recordings.length) return
    const untouched = sync === automaticSync || (!sync.references.length && !sync.nudge && !Object.values(sync.adjust).some(Boolean))
    if (untouched) synchronise()
    // nobody has compared the new files with the position chosen by the user
    else if (get().syncInfo?.method === 'gps') set({ syncInfo: undefined })
    // as long as the motion is being measured only the clock of the camera is known: try again afterwards
    if (analysing) return
    needsSync = false
    const { project, syncInfo } = get()
    if (project.candidates.length || (untouched && syncInfo?.method === 'none')) return
    suggestNewCuts()
    suggestNewCandidates()
    set({ undoStack: [] })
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
    const withMotion = !usesCameraGps()
    set(s => ({ analysing: withMotion ? s.recordings.filter(r => !r.motion).length : 0 }))
    firstRun()
    set({ view: fullRange(), time: get().placements[0]?.t0 ?? fullRange().t0 })
    await prepareMedia()
}

/** videos, a GPX file, or folders with them */
export const addFiles = async (paths: string[]) => {
    if (!paths.length) return
    const ok = await guarded(t('Dateien werden gelesen …', 'Reading files …'), async () => {
        const files = await window.studio.expand(paths)
        const tracks = files.filter(f => /\.gpx$/i.test(f)), videos = files.filter(f => /\.(mp4|mov)$/i.test(f))
        if (!files.length) throw new Error(t('Hier gibt es keine Aufnahmen (MP4, MOV) und keine GPX-Datei.', 'There are no recordings (MP4, MOV) and no GPX file here.'))
        if (tracks.length === 1) await loadGpx(tracks[0])
        else if (tracks.length) notify(t(`${tracks.length} GPX-Dateien gefunden: bitte die richtige einzeln auswählen.`, `${tracks.length} GPX files found: please choose the right one.`))
        if (videos.length) await loadVideos([...get().project.videoFiles, ...videos])
        return true
    })
    if (!ok) return
    needsSync = true
    await afterLoad()
}

export const removeRecording = (id: string) => {
    set(s => {
        const recordings = s.recordings.filter(r => r.id !== id)
        return { recordings, project: { ...s.project, videoFiles: recordings.flatMap(r => r.chapters.map(c => c.path)), sync: { ...s.project.sync, references: s.project.sync.references.filter(r => r.recId !== id) } } }
    })
    refresh(get().project)
}

// ---- synchronisation ----------------------------------------------------------------------------------------

/** Changes the synchronisation: the picture in the player stays the same, and the stops belong to other pictures */
const setSync = (sync: Project['sync'], group?: string) => {
    const { recordings, placements, time, track, project } = get()
    const before = placements.find(p => time >= p.t0 && time < p.t1), first = placements[0]
    const cuts = track ? mergeCuts(project.cuts, project.cuts.length ? suggestCuts(track, placeRecordings(recordings, sync), project.stops) : []) : project.cuts
    edit({ sync, cuts }, group)
    const after = get().placements
    const now = before && after.find(p => p.rec.id === before.rec.id)
    if (now) seek(now.t0 + time - before.t0, true)
    return first ? after.find(p => p.rec.id === first.rec.id)!.t0 - first.t0 : 0
}

export const synchronise = () => {
    const { recordings, track } = get()
    if (!track || !recordings.length) return
    const { sync, method, confidence } = autoSync(recordings, track, timeZone)
    automaticSync = sync
    const moved = setSync(sync)
    set({ syncInfo: { method, confidence, moved } })
}

/** the picture that is visible now was taken at `rideTime` */
export const matchTime = (rideTime: number) => {
    const { placements, project, time } = get()
    const p = placements.find(p => time >= p.t0 && time < p.t1)
    if (!p) return
    setSync(withReference(project.sync, { recId: p.rec.id, at: time - p.t0, t: rideTime }))
    set({ tool: 'select', syncInfo: { method: 'reference', confidence: 1, moved: rideTime - time } })
    notify(t(`Referenzpunkt gesetzt: Aufnahme um ${num(Math.abs(rideTime - time), 1)} s verschoben.`, `Reference point set: recording shifted by ${num(Math.abs(rideTime - time), 1)} s.`), true)
}
export const removeReference = (recId: string) => {
    const { sync } = get().project
    setSync({ ...sync, references: sync.references.filter(r => r.recId !== recId) })
    set({ syncInfo: undefined })
}
export const shiftVideos = (seconds: number, recId?: string) => {
    const { sync } = get().project, round = (v: number) => Math.round(v * 10) / 10
    setSync(recId
        ? { ...sync, adjust: { ...sync.adjust, [recId]: round((sync.adjust[recId] ?? 0) + seconds) } }
        : { ...sync, nudge: round(sync.nudge + seconds) }, `shift-${recId ?? 'all'}`)
}

// ---- stops, candidates, corrections -------------------------------------------------------------------------

const byTime = (a: Interval, b: Interval) => a.t0 - b.t0
const countryAt = (time: number) => {
    const p = currentSample(get().track, time)
    return (p && iso1A2Code([p.lng, p.lat])) ?? ''
}
export { countryAt }

export const suggestNewCuts = () => {
    const { track, placements, project } = get()
    if (track) edit({ cuts: mergeCuts(project.cuts, suggestCuts(track, placements, project.stops)) })
}
/** one video per recording, or videos of about `seconds` */
export const suggestNewCandidates = (seconds?: number) => {
    const { track, placements, project, rideName } = get()
    if (!track) return
    const found = suggestCandidates(track, placements, project.cuts, rideName || t('Fahrt', 'Ride'), countryAt, seconds)
    if (!found.length) { notify(t('Es wurde kein zusammenhängendes gefilmtes Stück gefunden, das länger als 1 km ist.', 'No continuous filmed part that is longer than 1 km was found.')); return }
    edit({ candidates: found })
    set({ activeId: undefined })
}
/** asks first if work of the user would be lost */
export const suggestAgain = async (seconds?: number) => {
    const { candidates } = get().project, mine = candidates.filter(c => !c.suggested).length
    if (!mine || await window.studio.ask({
        warning: true, message: t(`Alle ${candidates.length} Videos ersetzen?`, `Replace all ${candidates.length} videos?`),
        detail: t(`${mine} davon hast du angelegt oder bearbeitet.`, `You have created or edited ${mine} of them.`), yes: t('Ersetzen', 'Replace'), no: t('Abbrechen', 'Cancel')
    })) suggestNewCandidates(seconds)
}

export const openCandidate = (id: string, step: Step = 'range') => {
    const c = get().project.candidates.find(c => c.id === id)
    if (!c) return
    const { time } = get()
    set({ activeId: id, tab: 'candidates', selection: undefined, selectedId: undefined, issueId: undefined, tool: 'select', playing: false })
    if (time < c.t0 || time > c.t1) seek(c.t0)
    setStep(step)
    setView(viewRange())
}
export const closeCandidate = () => { set({ activeId: undefined, selectedId: undefined, issueId: undefined, selection: undefined, playing: false }); setView(fullRange()) }
export const setStep = (step: Step) => {
    const { view } = get(), c = activeCandidate(), all = !!c && view.t0 <= c.t0 && view.t1 >= c.t1
    set({ step, playing: false, tool: 'select' })
    if (step === 'test') set({ skipCuts: true })
    setView(all ? viewRange() : view)
}
export const openTab = (tab: Tab) => {
    set({ tab, tool: 'select', playing: false })
    if (activeCandidate()) setView(viewRange())
}
/** with some space on both sides */
export const showRange = ({ t0, t1 }: Interval, margin = (t1 - t0) * 0.04) => setView({ t0: t0 - margin, t1: t1 + margin })

export const addCandidate = (range: Interval, open = true) => {
    const { project, rideName } = get()
    if (range.t1 - range.t0 < 10) { notify(t('Ein Video muss mindestens 10 Sekunden lang sein.', 'A video must be at least 10 seconds long.')); return }
    const c = newCandidate(range, `${rideName || t('Fahrt', 'Ride')} ${project.candidates.length + 1}`, countryAt(range.t0))
    const { candidates, replaced } = replaceSuggestions(project.candidates, range)
    edit({ candidates: [...candidates, c].sort(byTime) })
    if (replaced.length) notify(t(`${replaced.map(r => `„${r.name}“`).join(', ')}: Vorschlag mit demselben Stück, wird nicht mehr exportiert.`, `${replaced.map(r => `“${r.name}”`).join(', ')}: suggestion with the same part, not exported any more.`), true)
    if (open) openCandidate(c.id)
    return c
}
export const updateCandidate = (id: string, change: Partial<Candidate>, group?: string) =>
    edit({ candidates: get().project.candidates.map(c => c.id === id ? { ...c, suggested: undefined, ...change } : c) }, group)

const TOO_SHORT = 10
/** Starts a new video, or moves the start of the open one */
export const startHere = (time = get().time) => {
    const c = activeCandidate()
    if (!c) { set({ started: time }); return }
    if (time > c.t1 - TOO_SHORT) { notify(t('Der Start muss mindestens 10 Sekunden vor dem Ende liegen.', 'The start must be at least 10 seconds before the end.')); return }
    setEdge(c.id, 't0', time)
    setView(viewRange())
}
/** Ends the video that was started, or moves the end of the open one */
export const endHere = (time = get().time) => {
    const c = activeCandidate(), { started } = get()
    if (c) {
        if (time < c.t0 + TOO_SHORT) { notify(t('Das Ende muss mindestens 10 Sekunden nach dem Start liegen.', 'The end must be at least 10 seconds after the start.')); return }
        setEdge(c.id, 't1', time)
        setView(viewRange())
        return
    }
    if (started === undefined) return
    if (time < started + TOO_SHORT) {
        notify(time < started ? t('Diese Stelle liegt vor dem Start. Bitte weiter hinten beenden.', 'This place is before the start. Please end it further on.') : t('Das Video wäre kürzer als 10 Sekunden. Bitte weiter hinten beenden.', 'The video would be shorter than 10 seconds. Please end it further on.'))
        return
    }
    const added = addCandidate({ t0: started, t1: time }, false)
    set({ started: undefined })
    if (added) notify(t(`„${added.name}“ angelegt.`, `“${added.name}” created.`), true)
}
/** moves the start or end, everything that depends on it stays inside */
export const setEdge = (id: string, edge: 't0' | 't1', time: number, group?: string) => {
    const c = get().project.candidates.find(c => c.id === id)
    if (!c) return
    const t0 = edge === 't0' ? Math.min(time, c.t1 - 10) : c.t0, t1 = edge === 't1' ? Math.max(time, c.t0 + 10) : c.t1
    updateCandidate(id, {
        t0, t1, previewT: Math.min(t1 - 1, Math.max(t0, c.previewT)),
        parts: c.parts.map(p => ({ ...p, t0: Math.max(t0, p.t0), t1: Math.min(t1, p.t1) })).filter(p => p.t1 - p.t0 > 1)
    }, group)
}
export const splitCandidate = (id: string) => {
    const { project, time } = get()
    const c = project.candidates.find(c => c.id === id)
    if (!c || time < c.t0 + 10 || time > c.t1 - 10) return
    const inside = (t0: number, t1: number) => c.parts.filter(p => p.t0 >= t0 && p.t1 <= t1)
    const second: Candidate = { ...c, suggested: undefined, id: newId(), name: `${c.name} b`, t0: time, previewT: Math.max(c.previewT, time + 5), parts: inside(time, c.t1) }
    const first: Candidate = { ...c, suggested: undefined, t1: time, previewT: Math.min(c.previewT, time - 5), next: second.id, parts: inside(c.t0, time) }
    edit({ candidates: project.candidates.flatMap(x => x.id === id ? [first, second] : [x]) })
}
export const chainAll = () => edit({ candidates: chain(get().project.candidates).map(c => ({ ...c, suggested: undefined })) })

export const addCut = ({ t0, t1 }: Interval) => {
    const cut: Cut = { id: newId(), t0, t1, source: 'manual', enabled: true }
    edit({ cuts: [...get().project.cuts, cut].sort(byTime) })
    set({ selection: undefined, selectedId: cut.id })
}
export const updateCut = (id: string, change: Partial<Cut>, group?: string) =>
    edit({ cuts: get().project.cuts.map(c => c.id === id ? { ...c, ...change, edited: c.edited || change.t0 !== undefined || change.t1 !== undefined } : c) }, group)
export const toggleCut = (id: string) => {
    const cut = get().project.cuts.find(c => c.id === id)
    if (cut) updateCut(id, { enabled: !cut.enabled })
    set({ selectedId: id })
}
/** undefined: decided by the distance that is skipped */
export const setMarker = (key: string, marker: boolean | undefined) => {
    const { [key]: _, ...rest } = get().project.markers
    edit({ markers: marker === undefined ? rest : { ...rest, [key]: marker } })
}
export const removeItem = (id: string) => {
    const { cuts, candidates, corrections } = get().project
    if (cuts.some(c => c.id === id)) edit({ cuts: cuts.filter(c => c.id !== id) })
    else if (candidates.some(s => s.id === id)) edit({ candidates: candidates.filter(c => c.id !== id).map(c => c.next === id ? { ...c, next: undefined } : c) })
    else if (corrections.some(c => c.id === id)) edit({ corrections: corrections.filter(c => c.id !== id) })
    set(s => ({ selectedId: undefined, activeId: s.activeId === id ? undefined : s.activeId }))
}

/** by a key: easily pressed by accident */
export const deleteSelected = () => {
    const { selectedId, project } = get(), cut = project.cuts.find(c => c.id === selectedId)
    if (!cut) return
    removeItem(cut.id)
    notify(t(`${cut.source === 'stop' ? 'Stopp' : 'Schnitt'} gelöscht, das Stück bleibt im Video.`, `${cut.source === 'stop' ? 'Stop' : 'Cut'} deleted, this part stays in the video.`), true, {
        label: t('Rückgängig', 'Undo'),
        run: () => { const { cuts } = get().project; if (!cuts.some(c => c.id === cut.id)) edit({ cuts: [...cuts, cut].sort(byTime) }) }
    })
}

export const addCorrection = (...list: NewCorrection[]) =>
    edit({ corrections: [...get().project.corrections, ...list.map(c => ({ ...c, id: newId() }) as Correction)] })

/** the climb that is visible in the video starts/ends at the current picture */
export const markClimbHere = (edge: 'start' | 'end') => {
    const { track, time, project: { corrections } } = get()
    if (!track) return
    const mark = markClimb(track, corrections, time, edge)
    if (!mark || !('from' in mark)) { notify(t('Im Höhenprofil ist hier im Umkreis von 300 m kein passender Knick zu finden.', 'There is no matching bend in the elevation profile within 300 m.')); return }
    const at = (time: number) => sampleTrack(track, time).dist
    // a second mark for the same climb replaces the first
    const others = corrections.filter(c => c.kind !== mark.kind || Math.abs(at(c.t) - at(time)) > 300)
    edit({ corrections: [...others, { ...mark, id: newId() }] })
    const moved = at(mark.t) - at(mark.from)
    notify(t(`Höhenprofil um ${num(Math.abs(moved))} m nach ${moved > 0 ? 'hinten' : 'vorn'} verschoben.`, `Elevation profile moved ${moved > 0 ? 'forwards' : 'backwards'} by ${num(Math.abs(moved))} m.`), true)
}

/** without solution: the recommended one of each */
export const solveIssues = (issues: Issue[], solution?: Solution) =>
    edit(issues.reduce((changes, i) => ({ ...changes, ...solve(changes, i, solution ?? i.recommended) }), get().project))
export const reopenIssue = (issue: Issue) => edit(reopen(get().project, issue))
export const showIssue = (issue: Issue, zoom = true) => {
    set({ issueId: issue.id, selectedId: undefined, selection: undefined, playing: false })
    if (get().step !== 'tasks') setStep('tasks')
    if (zoom) showRange(issue, 40)
    seek((issue.t0 + issue.t1) / 2, true)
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

// ---- export presets -----------------------------------------------------------------------------------------

const storePresets = (presets: Preset[], defaultPreset: string | undefined) => {
    set({ presets, defaultPreset })
    void guarded(undefined, () => window.studio.savePresets(JSON.stringify({ presets, defaultId: defaultPreset }, null, 2)))
}
export const loadPresets = async () => {
    const { presets, defaultId } = readPresets(await window.studio.loadPresets())
    const settings = presets.find(p => p.id === defaultId)?.settings
    set(s => ({
        presets, defaultPreset: settings && defaultId,
        // only a project that has not been touched yet
        project: settings && !s.project.videoFiles.length && !s.project.gpxFile && sameSettings(s.project.exportSettings, STANDARD) ? { ...s.project, exportSettings: settings } : s.project
    }))
}
/** the same name replaces the preset */
export const savePreset = (name: string, settings: ExportSettings) => {
    const { presets, defaultPreset } = get(), old = presets.find(p => p.name === name)
    storePresets(old ? presets.map(p => p === old ? { ...p, settings } : p) : [...presets, { id: newId(), name, settings }], defaultPreset)
}
export const deletePreset = (id: string) => { const { presets, defaultPreset } = get(); storePresets(presets.filter(p => p.id !== id), defaultPreset === id ? undefined : defaultPreset) }
export const setDefaultPreset = (id: string | undefined) => storePresets(get().presets, id)

// ---- project files ------------------------------------------------------------------------------------------

/** Everything that belongs to the previous project is gone, except for the presets of the user */
const startProject = async (project: Project, origin: Origin | undefined, file?: string) => {
    if (autosaveTimer) await writeAutosave()
    session++
    preparing = undefined
    lastGroup = undefined
    needsSync = false
    autosaveOrigin = origin
    const { busy, presets, defaultPreset } = get()
    set({ ...initial(), project, file, busy, presets, defaultPreset })
}
/** for the start screen */
export const loadUnfinished = async () => {
    const [unfinished, backups] = await Promise.all([window.studio.loadAutosave(), window.studio.listBackups()])
    set({ unfinished, backups })
}
export const newProject = async () => {
    const { presets, defaultPreset } = get(), exportSettings = presets.find(p => p.id === defaultPreset)?.settings ?? STANDARD
    await startProject({ ...defaultProject(), exportSettings }, {})
    await loadUnfinished()
}

const loadProject = async (json: string, origin: Origin | undefined, file?: string) => {
    const project = readProject(json)
    if (!project) throw new Error(t('Keine gültige Projektdatei', 'Not a valid project file'))
    await startProject(project, origin, file)
    needsSync = !project.candidates.length
    if (project.gpxFile) await loadGpx(project.gpxFile)
    if (project.track.eleSource !== 'recorded' && get().track && await loadTerrain()) refresh()
    if (project.videoFiles.length) await loadVideos(project.videoFiles)
}
export const openProject = async () => {
    const res = await guarded(undefined, () => window.studio.openProject())
    if (res && await guarded(t('Projekt wird geladen …', 'Loading project …'), async () => { await loadProject(res.json, { file: res.json }, res.file); return true })) await afterLoad()
}
/** the autosaved project, or an earlier one */
export const restoreUnfinished = async (backup?: string) => {
    if (await guarded(t('Projekt wird geladen …', 'Loading project …'), async () => {
        const json = backup ? await window.studio.loadBackup(backup) : get().unfinished
        if (!json) throw new Error(t('Dieses Projekt kann nicht mehr gelesen werden.', 'This project cannot be read any more.'))
        await loadProject(json, backup ? { backup } : undefined)
        return true
    })) await afterLoad()
}
export const saveProject = () => guarded(undefined, async () => {
    const file = await window.studio.saveProject(JSON.stringify(get().project, null, 2), get().file)
    if (file) set({ file })
})

/** shows what is going to happen, before the computer is busy for a long time */
const confirmExport = (job: ExportJob, free: number | undefined) => {
    const chapters = get().recordings.flatMap(r => r.chapters)
    const videos = job.items.map(item => {
        const source = chapters.find(c => c.path === item.pieces[0].path)!, fps = item.fps.num / item.fps.den
        return { width: source.width, height: source.height, fps, seconds: item.pieces.reduce((s, p) => s + p.frames, 0) / fps }
    })
    const sizes = videos.map(v => estimateSize(job.settings, v)), needed = neededSpace(sizes), short = free !== undefined && free < needed
    const n = videos.length, total = duration(videos.reduce((s, v) => s + v.seconds, 0))
    return window.studio.ask({
        warning: short, message: short ? t('Der Platz auf dem Laufwerk reicht vielleicht nicht.', 'There may not be enough space on the drive.') : n === 1 ? t('1 Video exportieren?', 'Export 1 video?') : t(`${n} Videos exportieren?`, `Export ${n} videos?`),
        detail: [
            `${n === 1 ? t('1 Video', '1 video') : t(`${n} Videos`, `${n} videos`)}, ${t('zusammen', 'total')} ${total}`,
            `${t('Geschätzte Größe', 'Estimated size')}: ${sizeRange(sumSizes(sizes))}`,
            `${t('Während des Exports nötig', 'Needed during the export')}: ${t('bis zu', 'up to')} ${fileSize(needed)}`,
            ...free === undefined ? [] : [`${t('Frei', 'Free')}: ${fileSize(free)}`],
            `${t('Ordner', 'Folder')}: ${job.dir}`
        ].join('\n'),
        yes: short ? t('Trotzdem exportieren', 'Export anyway') : t('Export starten', 'Start the export'), no: t('Abbrechen', 'Cancel')
    })
}

/** all enabled candidates, or only one */
export const runExport = (only?: string) => guarded(undefined, async () => {
    const { project, placements, track } = get()
    if (!track) return
    const wrong = project.candidates.find(c => (only ? c.id === only : c.enabled) && !/^([A-Z]{2})?$/.test(c.country))
    if (wrong) throw new Error(`"${wrong.name}": ${t('Das Land muss aus zwei Buchstaben bestehen, z.B. DE', 'The country must have two letters, e.g. DE')}`)
    const dir = await window.studio.chooseFolder()
    if (!dir) return
    const job = createExportJob(project, placements, track, dir, only)
    if (!await confirmExport(job, await window.studio.freeSpace(dir).catch(() => undefined))) return
    set({ exportProgress: { item: 0, step: 'video', progress: 0, overall: 0, bytes: 0, total: job.items.length, since: Date.now() }, playing: false })
    try {
        const done = await window.studio.export(job)
        if (done) set(s => ({ exported: { ...s.exported, ...Object.fromEntries(done.map(e => [e.id, e])) } }))
    }
    finally { set({ exportProgress: undefined }) }
})

export const listenToMain = () => {
    const offs = [
        window.studio.onProxyProgress((file, progress) => set(s => s.media[file] ? { media: { ...s.media, [file]: { ...s.media[file], progress } } } : {})),
        window.studio.onExportProgress(p => set(s => s.exportProgress ? { exportProgress: { ...s.exportProgress, ...p } } : {}))
    ]
    return () => offs.forEach(off => off())
}

export const currentSample = (track: RideTrack | undefined, time: number) => track ? sampleTrack(track, time) : undefined

/** the reference point can be skipped */
export const useCertainMatch = () => useStudio(s => isCertain(s.syncInfo, s.placements, s.track))

export const activeCandidate = () => {
    const { project, activeId } = get()
    return project.candidates.find(c => c.id === activeId)
}

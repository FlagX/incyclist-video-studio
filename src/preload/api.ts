import type { TerrainSample } from '../core/track'
import type { MotionSignal, Recording } from '../core/types'
import type { Backup, Origin } from '../main/autosave'
import type { ExportedRoute, ExportJob, ExportProgress } from '../main/exporter'

export interface ScanReply { recordings: Recording[], errors: { file: string, message: string }[] }

export interface Question { message: string, detail?: string, yes: string, no: string, warning?: boolean }

/** Functions of the main process that the user interface can call */
export interface StudioApi {
    chooseVideos(): Promise<string[]>
    chooseVideoFolder(): Promise<string[]>
    chooseImage(): Promise<string | undefined>
    /** replaces folders by the videos and GPX files in them */
    expand(paths: string[]): Promise<string[]>
    chooseGpx(): Promise<string | undefined>
    chooseFolder(): Promise<string | undefined>
    pathOf(file: File): string
    scan(files: string[]): Promise<ScanReply>
    readText(file: string): Promise<string>
    /** returns the file that the editor plays */
    proxy(file: string, duration: number): Promise<string>
    motion(files: string[]): Promise<MotionSignal>
    /** of a video or an image file */
    thumbnail(file: string, time: number): Promise<string>
    terrain(points: { t: number, lat: number, lng: number }[]): Promise<TerrainSample[]>
    /** returns the path, or undefined if the user cancelled */
    saveProject(json: string, file?: string): Promise<string | undefined>
    openProject(): Promise<{ file: string, json: string } | undefined>
    /** `origin`: another project than the one that was autosaved last */
    autosave(json: string, origin?: Origin): Promise<void>
    loadAutosave(): Promise<string | undefined>
    /** unfinished projects that were replaced, newest first */
    listBackups(): Promise<Backup[]>
    loadBackup(name: string): Promise<string | undefined>
    /** export presets of the user, for all projects */
    savePresets(json: string): Promise<void>
    loadPresets(): Promise<string | undefined>
    /** bytes */
    freeSpace(dir: string): Promise<number>
    ask(question: Question): Promise<boolean>
    /** undefined: cancelled */
    export(job: ExportJob): Promise<ExportedRoute[] | undefined>
    cancelExport(): Promise<void>
    reveal(file: string): Promise<void>
    onProxyProgress(fn: (file: string, progress: number) => void): () => void
    onExportProgress(fn: (p: ExportProgress) => void): () => void
}

export const mediaUrl = (file: string) => `media://file/${encodeURIComponent(file)}`

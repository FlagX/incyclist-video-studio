import type { TerrainSample } from '../core/track'
import type { MotionSignal, Recording } from '../core/types'
import type { ExportedRoute, ExportJob, ExportProgress } from '../main/exporter'

export interface ScanReply { recordings: Recording[], errors: { file: string, message: string }[] }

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
    autosave(json: string): Promise<void>
    loadAutosave(): Promise<string | undefined>
    /** export presets of the user, for all projects */
    savePresets(json: string): Promise<void>
    loadPresets(): Promise<string | undefined>
    /** undefined: cancelled */
    export(job: ExportJob): Promise<ExportedRoute[] | undefined>
    cancelExport(): Promise<void>
    reveal(file: string): Promise<void>
    onProxyProgress(fn: (file: string, progress: number) => void): () => void
    onExportProgress(fn: (p: ExportProgress) => void): () => void
}

export const mediaUrl = (file: string) => `media://file/${encodeURIComponent(file)}`

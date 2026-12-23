import type { ExportJob, ExportSegment } from '../main/exporter'
import { fileBases, nextSegmentId, outputFps, planPieces } from './route'
import { keptIntervals } from './suggest'
import type { Placement } from './sync'
import type { RideTrack } from './track'
import type { Project } from './types'

/** finds the file and the time within it for a ride time */
export const locate = (placements: Placement[], t: number) => {
    for (const { rec, t0, t1 } of placements) {
        if (t < t0 || t >= t1) continue
        const chapter = rec.chapters.findLast(c => t - t0 >= c.start) ?? rec.chapters[0]
        return { rec, chapter, time: t - t0 - chapter.start, start: t0 + chapter.start }
    }
    return undefined
}

export const createExportJob = (project: Project, placements: Placement[], track: RideTrack, dir: string): ExportJob => {
    const segments = project.segments.filter(s => s.enabled).sort((a, b) => a.t0 - b.t0)
    const { exportSettings: settings, cuts } = project
    const bases = fileBases(segments, settings.country)
    // all segments of a chain get the same frame rate
    const fps = outputFps(placements[0]?.rec.chapters[0].fps ?? 30)

    return {
        dir, fps, settings, track,
        segments: segments.map((s, i): ExportSegment => {
            const kept = keptIntervals(s, placements, cuts)
            const preview = locate(placements, s.previewT) ?? (kept[0] && locate(placements, kept[0].t0))
            if (!kept.length || !preview) throw new Error(`"${s.name}": no video in this segment`)
            return {
                id: s.id, title: s.name, base: bases[i], next: nextSegmentId(segments, i, settings),
                pieces: planPieces(kept, placements, fps),
                preview: { path: preview.chapter.path, time: preview.time }
            }
        })
    }
}

import type { ExportItem, ExportJob } from '../main/exporter'
import { buildRoute, fileBases, type Fps, outputFps, type Piece, planPieces } from './route'
import { findJoins, type Join, keptIntervals } from './suggest'
import type { Placement } from './sync'
import type { RideTrack } from './track'
import type { Candidate, ExportSettings, Interval, Project } from './types'

/** finds the file and the time within it for a ride time */
export const locate = (placements: Placement[], t: number) => {
    for (const { rec, t0, t1 } of placements) {
        if (t < t0 || t >= t1) continue
        const chapter = rec.chapters.findLast(c => t - t0 >= c.start) ?? rec.chapters[0]
        return { rec, chapter, time: t - t0 - chapter.start, start: t0 + chapter.start }
    }
    return undefined
}

export interface CandidatePlan { kept: Interval[], joins: Join[], pieces: Piece[], fps: Fps }

/** What of the ride gets into the video of a candidate. The preview in the editor uses the same plan as the export. */
export const planCandidate = (range: Interval, project: Pick<Project, 'cuts' | 'markers'> & { exportSettings?: Pick<ExportSettings, 'fps'> }, placements: Placement[], track: RideTrack): CandidatePlan => {
    const kept = keptIntervals(range, placements, project.cuts)
    const joins = findJoins(kept, track, placements, project.cuts, project.markers)
    // all videos of a ride get the same frame rate
    const fps = outputFps(placements[0]?.rec.chapters[0].fps ?? 30, project.exportSettings?.fps)
    return { kept, joins, fps, pieces: planPieces(kept, placements, fps, joins) }
}

export const planRoute = (plan: CandidatePlan, track: RideTrack) => {
    try { return plan.pieces.length ? buildRoute(plan.pieces, track, plan.fps) : undefined }
    catch { return undefined }
}

export const createExportJob = (project: Project, placements: Placement[], track: RideTrack, dir: string, only?: string): ExportJob => {
    // the names must not depend on what is exported this time
    const all = [...project.candidates].sort((a, b) => a.t0 - b.t0), bases = fileBases(all)
    const item = (c: Candidate): ExportItem => {
        const { kept, pieces, fps } = planCandidate(c, project, placements, track)
        const frame = locate(placements, c.previewT) ?? (kept[0] && locate(placements, kept[0].t0))
        const preview = c.previewImage ? { path: c.previewImage, time: 0 } : frame && { path: frame.chapter.path, time: frame.time }
        if (!pieces.length || !preview) throw new Error(`"${c.name}": nothing was filmed in this part`)
        return {
            id: c.id, title: c.name, base: bases[all.indexOf(c)], country: c.country, description: c.description, fps, pieces, preview,
            next: all.some(o => o.id === c.next) ? c.next : undefined,
            parts: c.parts
        }
    }
    return { dir, track, settings: project.exportSettings, items: all.filter(c => only ? c.id === only : c.enabled).map(item) }
}

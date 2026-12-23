import type { Chapter, Recording } from './types'

/**
 * GoPro file names: GH010123 / GX020123 (chapter 1 / 2 of video 0123),
 * older models: GOPR0123 / GP010123 (first / second file of video 0123)
 */
export const parseGoProName = (file: string): { video: string, chapter: number } | undefined => {
    const name = file.split(/[\\/]/).at(-1)!
    const modern = /^G([HXSL])(\d{2})(\d{4})\.\w+$/i.exec(name)
    if (modern) return { video: `${modern[1].toUpperCase()}${modern[3]}`, chapter: Number(modern[2]) }
    if (/^GOPR\d{4}\.\w+$/i.test(name)) return { video: name.slice(4, 8), chapter: 0 }
    const old = /^GP(\d{2})(\d{4})\.\w+$/i.exec(name)
    return old ? { video: old[2], chapter: Number(old[1]) } : undefined
}

/** possible names of the low resolution file the camera writes next to the video */
export const lrvNames = (file: string): string[] => {
    const name = file.replace(/\.\w+$/, '')
    return [...new Set([name.replace(/G[HXS](\d{6})$/i, 'GL$1'), name])].flatMap(n => [`${n}.LRV`, `${n}.lrv`])
}

export type ScannedFile = Omit<Chapter, 'start'> & { created: number }

export const groupChapters = (files: ScannedFile[]): Recording[] => {
    const groups = new Map<string, { file: ScannedFile, chapter: number }[]>()
    for (const file of files) {
        const go = parseGoProName(file.path)
        const dir = file.path.slice(0, -file.path.split(/[\\/]/).at(-1)!.length)
        const key = go ? `${dir}|${go.video}|${file.width}x${file.height}|${file.codec}` : file.path
        const group = groups.get(key) ?? []
        group.push({ file, chapter: go?.chapter ?? 0 })
        groups.set(key, group)
    }
    return [...groups.values()].map(group => {
        group.sort((a, b) => a.chapter - b.chapter)
        let start = 0
        const chapters = group.map(({ file: { created: _, ...chapter } }) => {
            const res = { ...chapter, start }
            start += chapter.duration
            return res
        })
        const name = chapters[0].path.split(/[\\/]/).at(-1)!
        return { id: chapters[0].path, name, chapters, duration: start, created: group[0].file.created }
    }).sort((a, b) => a.created - b.created || a.name.localeCompare(b.name))
}

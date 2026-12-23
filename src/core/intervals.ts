import type { Interval } from './types'

export const mergeIntervals = (list: Interval[], maxGap = 0): Interval[] => {
    const res: Interval[] = []
    for (const { t0, t1 } of [...list].sort((a, b) => a.t0 - b.t0)) {
        const last = res.at(-1)
        if (last && t0 <= last.t1 + maxGap)
            last.t1 = Math.max(last.t1, t1)
        else if (t1 > t0)
            res.push({ t0, t1 })
    }
    return res
}

export const intersect = (list: Interval[], range: Interval): Interval[] =>
    list.map(i => ({ t0: Math.max(i.t0, range.t0), t1: Math.min(i.t1, range.t1) })).filter(i => i.t1 > i.t0)

export const subtract = (list: Interval[], remove: Interval[]): Interval[] => {
    let res = list.map(({ t0, t1 }) => ({ t0, t1 }))
    for (const r of remove) {
        res = res.flatMap(i => {
            if (r.t1 <= i.t0 || r.t0 >= i.t1) return [i]
            return [{ t0: i.t0, t1: r.t0 }, { t0: r.t1, t1: i.t1 }].filter(p => p.t1 > p.t0)
        })
    }
    return res
}

export const totalLength = (list: Interval[]) => list.reduce((sum, i) => sum + i.t1 - i.t0, 0)

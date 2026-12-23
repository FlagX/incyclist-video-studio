/** Minimal MP4/MOV reader: reads the index only, never the (many GB of) video data. */

export interface ByteSource {
    size: number
    read(offset: number, length: number): Promise<Uint8Array>
}

export interface Mp4Sample { offset: number, size: number, time: number, duration: number }

export interface Mp4Info {
    created: number
    duration: number
    video?: { codec: string, width: number, height: number, fps: number, frames: number, duration: number }
    /** samples of the GoPro telemetry track */
    telemetry?: Mp4Sample[]
}

interface Box { type: string, start: number, end: number }

const EPOCH_1904 = 2082844800
const MAX_MOOV = 512 * 1024 * 1024

class View {
    private readonly dv: DataView
    constructor(readonly bytes: Uint8Array) { this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) }
    u8(o: number) { return this.dv.getUint8(o) }
    u16(o: number) { return this.dv.getUint16(o) }
    u32(o: number) { return this.dv.getUint32(o) }
    u64(o: number) { return this.u32(o) * 2 ** 32 + this.u32(o + 4) }
    tag(o: number) { return String.fromCharCode(...this.bytes.subarray(o, o + 4)) }

    boxes(start: number, end: number): Box[] {
        const res: Box[] = []
        let pos = start
        while (pos + 8 <= end) {
            let size = this.u32(pos)
            let header = 8
            if (size === 1 && pos + 16 <= end) { size = this.u64(pos + 8); header = 16 }
            else if (size === 0) size = end - pos
            if (size < header || pos + size > end) break
            res.push({ type: this.tag(pos + 4), start: pos + header, end: pos + size })
            pos += size
        }
        return res
    }
    find(box: { start: number, end: number }, ...path: string[]): Box | undefined {
        let current: { start: number, end: number } | undefined = box
        for (const type of path) {
            if (!current) return undefined
            current = this.boxes(current.start, current.end).find(b => b.type === type)
        }
        return current as Box | undefined
    }
}

const readMoov = async (src: ByteSource): Promise<View> => {
    let pos = 0
    while (pos + 8 <= src.size) {
        const head = new View(await src.read(pos, Math.min(16, src.size - pos)))
        let size = head.u32(0)
        if (size === 1) size = head.u64(8)
        else if (size === 0) size = src.size - pos
        if (size < 8) break
        if (head.tag(4) === 'moov') {
            if (size > MAX_MOOV || pos + size > src.size) break
            return new View(await src.read(pos, size))
        }
        pos += size
    }
    throw new Error('Not a complete MP4 file (index is missing)')
}

const readSamples = (v: View, stbl: Box, timescale: number): Mp4Sample[] => {
    const stsz = v.find(stbl, 'stsz'), stsc = v.find(stbl, 'stsc'), stts = v.find(stbl, 'stts')
    const stco = v.find(stbl, 'stco'), co64 = v.find(stbl, 'co64')
    const chunkBox = stco ?? co64
    if (!stsz || !stsc || !stts || !chunkBox) return []

    const fixed = v.u32(stsz.start + 4)
    const count = v.u32(stsz.start + 8)
    const sizeOf = (i: number) => fixed || v.u32(stsz.start + 12 + i * 4)

    const samples: Mp4Sample[] = []
    const chunks = v.u32(chunkBox.start + 4)
    const runs = v.u32(stsc.start + 4)
    let run = 0
    for (let c = 0; c < chunks && samples.length < count; c++) {
        while (run + 1 < runs && v.u32(stsc.start + 8 + (run + 1) * 12) <= c + 1) run++
        const perChunk = v.u32(stsc.start + 8 + run * 12 + 4)
        let offset = stco ? v.u32(chunkBox.start + 8 + c * 4) : v.u64(chunkBox.start + 8 + c * 8)
        for (let k = 0; k < perChunk && samples.length < count; k++) {
            const size = sizeOf(samples.length)
            samples.push({ offset, size, time: 0, duration: 0 })
            offset += size
        }
    }

    let i = 0, time = 0
    const entries = v.u32(stts.start + 4)
    for (let e = 0; e < entries; e++) {
        const n = v.u32(stts.start + 8 + e * 8), delta = v.u32(stts.start + 12 + e * 8)
        for (let k = 0; k < n && i < samples.length; k++, i++) {
            samples[i].time = time / timescale
            samples[i].duration = delta / timescale
            time += delta
        }
    }
    return samples
}

export const readMp4 = async (src: ByteSource): Promise<Mp4Info> => {
    const v = await readMoov(src)
    const moov = v.boxes(0, v.bytes.length)[0]
    const mvhd = v.find(moov, 'mvhd')
    if (!mvhd) throw new Error('Not a valid MP4 file')

    const long = v.u8(mvhd.start) === 1
    const created = (long ? v.u64(mvhd.start + 4) : v.u32(mvhd.start + 4)) - EPOCH_1904
    const timescale = v.u32(mvhd.start + (long ? 20 : 12))
    const duration = (long ? v.u64(mvhd.start + 24) : v.u32(mvhd.start + 16)) / timescale
    const info: Mp4Info = { created: created > 0 ? created : 0, duration }

    for (const trak of v.boxes(moov.start, moov.end).filter(b => b.type === 'trak')) {
        const mdhd = v.find(trak, 'mdia', 'mdhd'), hdlr = v.find(trak, 'mdia', 'hdlr'), stbl = v.find(trak, 'mdia', 'minf', 'stbl')
        const stsd = stbl && v.find(stbl, 'stsd')
        if (!mdhd || !hdlr || !stbl || !stsd || stsd.end - stsd.start < 16) continue

        const long = v.u8(mdhd.start) === 1
        const ts = v.u32(mdhd.start + (long ? 20 : 12))
        const trackDuration = (long ? v.u64(mdhd.start + 24) : v.u32(mdhd.start + 16)) / ts
        const handler = v.tag(hdlr.start + 8)
        const format = v.tag(stsd.start + 12)

        if (handler === 'vide' && !info.video) {
            const stsz = v.find(stbl, 'stsz')
            const frames = stsz ? v.u32(stsz.start + 8) : 0
            const entry = stsd.start + 8
            info.video = {
                codec: format, frames, duration: trackDuration,
                width: v.u16(entry + 32), height: v.u16(entry + 34),
                fps: trackDuration > 0 ? frames / trackDuration : 0
            }
        }
        else if (format === 'gpmd') {
            info.telemetry = readSamples(v, stbl, ts)
        }
    }
    return info
}

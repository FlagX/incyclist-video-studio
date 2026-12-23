// Writes the simulated ride as GoPro-like files + GPX: node scripts/make-test-ride.mjs [folder]
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import path from 'node:path'
import ffmpeg from 'ffmpeg-static'
import { BLOCKS, encodeTime, gpxOf, recordGps, simulate, START } from './ride-model.mjs'

const out = path.resolve(process.argv[2] ?? 'testdata')
const W = 416, H = 234, FPS = 30000 / 1001
/** the clock of the camera shows local time (UTC+2) and is 37 s fast */
const CAMERA_CLOCK = 2 * 3600 + 37

await mkdir(out, { recursive: true })
const ride = simulate()
await writeFile(path.join(out, 'activity_garmin.gpx'), gpxOf(recordGps(ride)))

const TEX = 1 << 16
const noise = Uint8Array.from({ length: TEX + 4096 }, () => 60 + Math.random() * 130)

const render = (t, frame) => {
    const { s, v } = ride.at(t)
    const shake = v > 0.3 ? Math.round(Math.sin(t * 23) * 2 + Math.sin(t * 37)) : 0
    frame.fill(200, 0, W * H)
    for (let y = 90; y < H; y++) {
        const depth = 900 / (y - 80)
        const row = Math.floor((s + depth) * 6) * 797
        for (let x = 0; x < W; x += 4) frame.fill(noise[(row + ((x + shake * 4) >> 3) * 13) % TEX], y * W + x, y * W + x + 4)
    }
    if (v < 0.1) {                                  // other traffic while waiting
        const cx = Math.floor((t * 90) % (W * 3))
        for (let y = 110; y < 140; y++) if (cx < W - 40) frame.fill(20, y * W + cx, y * W + cx + 40)
    }
    encodeTime(t).forEach((bit, i) => { for (let y = 0; y < 16; y++) frame.fill(bit ? 235 : 16, y * W + i * 16, y * W + i * 16 + 16) })
}

const encode = async (file, t0, t1, created) => {
    const p = spawn(ffmpeg, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${W}x${H}`, '-r', '30000/1001', '-i', '-',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-g', '30', '-pix_fmt', 'yuv420p',
        '-metadata', `creation_time=${new Date(Math.floor(created) * 1000).toISOString()}`, path.join(out, file)], { stdio: ['pipe', 'inherit', 'inherit'] })
    const frames = Math.floor((t1 - t0) * FPS)
    for (let i = 0; i < frames; i++) {
        const frame = Buffer.allocUnsafe(W * H)
        render(t0 + i / FPS, frame)
        if (!p.stdin.write(frame)) await once(p.stdin, 'drain')
    }
    p.stdin.end()
    const [code] = await once(p, 'close')
    if (code) throw new Error(`ffmpeg failed for ${file}`)
    return t0 + frames / FPS
}

if (BLOCKS * 16 > W) throw new Error('barcode does not fit')
const [a, b] = ride.clips
// the first recording is split into two files, as the camera does with 4 GB files
const middle = await encode('GH010042.MP4', a.t0, a.t0 + 200, a.t0 + CAMERA_CLOCK)
await Promise.all([
    encode('GH020042.MP4', middle, a.t1, a.t0 + CAMERA_CLOCK),
    encode('GH010043.MP4', b.t0, b.t1, b.t0 + CAMERA_CLOCK)
])
await writeFile(path.join(out, 'truth.json'), JSON.stringify({ start: START, length: ride.length, clips: ride.clips, cameraClock: CAMERA_CLOCK }, null, 2))
console.log(`Test ride written to ${out}: ${(ride.length / 1000).toFixed(1)} km, ${Math.round((ride.end - START) / 60)} min`)

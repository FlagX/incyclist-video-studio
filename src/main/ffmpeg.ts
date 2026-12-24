import { spawn } from 'node:child_process'
import os from 'node:os'

let binary = 'ffmpeg'
export const setFfmpegPath = (path: string) => { binary = path }

export class CancelledError extends Error { constructor() { super('cancelled') } }
class StalledError extends Error { constructor() { super('ffmpeg: no progress') } }

interface RunOptions {
    signal?: AbortSignal
    /** seconds and bytes of output written so far */
    onProgress?: (seconds: number, bytes: number) => void
    onData?: (chunk: Buffer) => void
    /** give up if the output does not grow for this time (ms) */
    stallTimeout?: number
}

export const runFfmpeg = (args: string[], { signal, onProgress, onData, stallTimeout }: RunOptions = {}): Promise<void> =>
    new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new CancelledError())
        const p = spawn(binary, ['-hide_banner', '-nostdin', '-v', 'error', '-stats_period', '0.5', '-progress', 'pipe:2', ...args],
            { stdio: ['ignore', onData ? 'pipe' : 'ignore', 'pipe'], windowsHide: true })
        // the computer should stay usable while a video is processed
        try { if (p.pid) os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL) } catch { /* not allowed: does not matter */ }

        const errors: string[] = []
        let rest = ''
        const abort = () => p.kill('SIGKILL')
        let stalled = false, written = 0, bytes = 0
        let timer: NodeJS.Timeout | undefined
        const watch = () => {
            if (!stallTimeout) return
            clearTimeout(timer)
            timer = setTimeout(() => { stalled = true; abort() }, stallTimeout)
        }
        watch()
        signal?.addEventListener('abort', abort, { once: true })
        if (onData) p.stdout?.on('data', onData)
        p.stderr!.setEncoding('utf8').on('data', (text: string) => {
            const lines = (rest + text).split(/\r?\n/)
            rest = lines.pop() ?? ''
            for (const line of lines) {
                const m = /^(\w+)=(.*)$/.exec(line)
                if (m?.[1] === 'total_size') bytes = Number(m[2]) || 0
                else if (m?.[1] === 'out_time_us') {
                    const time = Number(m[2])
                    if (time > written) { written = time; watch() }
                    if (time >= 0) onProgress?.(time / 1e6, bytes)
                }
                else if (!m && line.trim()) { errors.push(line); if (errors.length > 20) errors.shift() }
            }
        })
        p.on('error', err => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(err) })
        p.on('close', code => {
            clearTimeout(timer)
            signal?.removeEventListener('abort', abort)
            if (signal?.aborted) reject(new CancelledError())
            else if (code === 0) resolve()
            else if (stalled) reject(new StalledError())
            else reject(new Error(`ffmpeg: ${[...errors, rest].filter(Boolean).slice(-4).join(' / ') || `exit code ${code}`}`))
        })
    })

let hardwareDecoding = true
export const resetHardwareDecoding = () => { hardwareDecoding = true }

/**
 * Decodes HEVC with the graphics hardware (saves most of the CPU time with 4K) and falls back to software.
 * H.264 is always decoded in software: that is several times faster than copying the frames back from the hardware.
 * A hardware decoder can also hang without an error, e.g. in a virtual machine: it is not used again then.
 */
export const runDecoding = async (codec: string | undefined, args: (decoder: string[]) => string[], options: RunOptions = {}): Promise<void> => {
    if (hardwareDecoding && codec !== 'avc1') {
        try { return await runFfmpeg(args(['-hwaccel', 'auto']), { stallTimeout: 20_000, ...options }) }
        catch (err) {
            if (err instanceof CancelledError) throw err
            if (err instanceof StalledError) hardwareDecoding = false
        }
    }
    await runFfmpeg(args([]), { ...options, stallTimeout: undefined })
}

import { spawn } from 'node:child_process'
import os from 'node:os'

let binary = 'ffmpeg'
export const setFfmpegPath = (path: string) => { binary = path }

export class CancelledError extends Error { constructor() { super('cancelled') } }

interface RunOptions {
    signal?: AbortSignal
    /** seconds of output written so far */
    onProgress?: (seconds: number) => void
    onData?: (chunk: Buffer) => void
}

export const runFfmpeg = (args: string[], { signal, onProgress, onData }: RunOptions = {}): Promise<void> =>
    new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new CancelledError())
        const p = spawn(binary, ['-hide_banner', '-nostdin', '-v', 'error', '-stats_period', '0.5', '-progress', 'pipe:2', ...args],
            { stdio: ['ignore', onData ? 'pipe' : 'ignore', 'pipe'], windowsHide: true })
        // the computer should stay usable while a video is processed
        try { if (p.pid) os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL) } catch { /* not allowed: does not matter */ }

        const errors: string[] = []
        let rest = ''
        const abort = () => p.kill('SIGKILL')
        signal?.addEventListener('abort', abort, { once: true })
        if (onData) p.stdout?.on('data', onData)
        p.stderr!.setEncoding('utf8').on('data', (text: string) => {
            const lines = (rest + text).split(/\r?\n/)
            rest = lines.pop() ?? ''
            for (const line of lines) {
                const m = /^(\w+)=(.*)$/.exec(line)
                if (m?.[1] === 'out_time_us') { if (Number(m[2]) >= 0) onProgress?.(Number(m[2]) / 1e6) }
                else if (!m && line.trim()) { errors.push(line); if (errors.length > 20) errors.shift() }
            }
        })
        p.on('error', err => { signal?.removeEventListener('abort', abort); reject(err) })
        p.on('close', code => {
            signal?.removeEventListener('abort', abort)
            if (signal?.aborted) reject(new CancelledError())
            else if (code === 0) resolve()
            else reject(new Error(`ffmpeg: ${[...errors, rest].filter(Boolean).slice(-4).join(' / ') || `exit code ${code}`}`))
        })
    })

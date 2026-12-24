import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, test } from 'vitest'
import { CancelledError, resetHardwareDecoding, runDecoding, setFfmpegPath } from '../src/main/ffmpeg'

// a shell script in place of ffmpeg, which Windows cannot start
describe.skipIf(process.platform === 'win32')('hardware decoding', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'incyclist-ffmpeg-'))
    const log = path.join(dir, 'log')
    const args = (decoder: string[]) => [...decoder, '-i', 'x']
    const calls = () => readFileSync(log, 'utf8').trim().split('\n')
    const fake = (hardware: string) => {
        const file = path.join(dir, 'ffmpeg')
        writeFileSync(file, `#!/bin/sh\ncase "$*" in *-hwaccel*) echo hardware >> '${log}'; ${hardware};; *) echo software >> '${log}';; esac\n`)
        chmodSync(file, 0o755)
        setFfmpegPath(file)
    }
    // reports again and again, but always the same position
    const hang = 'while :; do echo out_time_us=1000 >&2; sleep 0.05; done'

    beforeEach(() => { writeFileSync(log, ''); resetHardwareDecoding() })
    afterAll(() => rmSync(dir, { recursive: true, force: true }))

    test('is used if it works', async () => {
        fake('exit 0')
        await runDecoding('hvc1', args)
        expect(calls()).toEqual(['hardware'])
    })

    test('is not used for H.264, where it is slower', async () => {
        fake('exit 0')
        await runDecoding('avc1', args)
        expect(calls()).toEqual(['software'])
    })

    test('an error leads to software', async () => {
        fake('exit 1')
        await runDecoding('hvc1', args)
        expect(calls()).toEqual(['hardware', 'software'])
    })

    test('a hanging decoder is stopped and not used again', async () => {
        fake(hang)
        await runDecoding('hvc1', args, { stallTimeout: 400 })
        await runDecoding('hvc1', args, { stallTimeout: 400 })
        expect(calls()).toEqual(['hardware', 'software', 'software'])
    })

    test('slow progress is not a hang', async () => {
        fake('for i in 1 2 3 4 5 6; do echo out_time_us=$i >&2; sleep 0.2; done')
        await runDecoding('hvc1', args, { stallTimeout: 800 })
        expect(calls()).toEqual(['hardware'])
    })

    test('cancelling does not start software', async () => {
        fake(hang)
        const abort = new AbortController()
        setTimeout(() => abort.abort(), 200)
        await expect(runDecoding('hvc1', args, { signal: abort.signal })).rejects.toBeInstanceOf(CancelledError)
        expect(calls()).toEqual(['hardware'])
    })
})

// Puts the ffmpeg binary for the installer into vendor/: node scripts/fetch-ffmpeg.mjs [mac-arm64 win-x64 ...]
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

const PLATFORM = { mac: 'darwin', win: 'win32', linux: 'linux' }
const root = path.resolve(import.meta.dirname, '..')
const source = path.dirname(createRequire(import.meta.url).resolve('ffmpeg-static/package.json'))
const current = `${Object.entries(PLATFORM).find(([, p]) => p === process.platform)?.[0]}-${process.arch}`

for (const target of process.argv.length > 2 ? process.argv.slice(2) : [current]) {
    const [name, arch] = target.split('-')
    if (!PLATFORM[name] || !arch) throw new Error(`unknown target ${target}, expected e.g. win-x64`)
    const dir = path.join(root, 'vendor/ffmpeg', target), file = name === 'win' ? 'ffmpeg.exe' : 'ffmpeg'
    if (existsSync(path.join(dir, file))) { console.log(`${target}: available`); continue }

    // the installer of ffmpeg-static downloads next to itself: use a copy, the original stays the one for this computer
    const temp = mkdtempSync(path.join(root, 'node_modules/.ffmpeg-'))
    try {
        cpSync(source, temp, { recursive: true, filter: f => !/^ffmpeg(\.|$)/.test(path.basename(f)) || f === source })
        execFileSync(process.execPath, ['install.js'], { cwd: temp, stdio: 'inherit', env: { ...process.env, npm_config_platform: PLATFORM[name], npm_config_arch: arch } })
        mkdirSync(dir, { recursive: true })
        copyFileSync(path.join(temp, file), path.join(dir, file))
        if (name !== 'win' || os.platform() !== 'win32') chmodSync(path.join(dir, file), 0o755)
        copyFileSync(path.join(source, 'LICENSE'), path.join(dir, 'LICENSE'))
        console.log(`${target}: ok`)
    }
    finally { rmSync(temp, { recursive: true, force: true }) }
}

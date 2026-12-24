import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** An unfinished project that was replaced by another one */
export interface Backup {
    name: string
    /** last change, ms since the epoch */
    changed: number
    videos: number
    /** name of the folder with its files */
    folder: string
}

/** Where the project comes from whose first change is being saved. Not needed if it continues the autosaved one. */
export interface Origin {
    /** content of the project file: if the autosave is the same there is nothing to protect */
    file?: string
    /** name of the backup: it becomes the autosave */
    backup?: string
}

const KEEP = 5
const NAME = /^\d+\.json$/

/** undefined: damaged or without any files */
const read = async (file: string) => {
    try {
        const json = await readFile(file, 'utf8'), project = JSON.parse(json)
        const first = project?.videoFiles?.[0] ?? project?.gpxFile
        return typeof first === 'string' ? { json, project, first, changed: Math.floor((await stat(file)).mtimeMs) } : undefined
    }
    catch { return undefined }
}

/** The project that is being worked on, saved after every change, and the last ones it has replaced */
export class Autosave {
    private readonly file: string
    private readonly dir: string
    private last: Promise<unknown> = Promise.resolve()

    constructor(folder: string) {
        this.file = path.join(folder, 'autosave.json')
        this.dir = path.join(folder, 'autosave-backups')
    }

    /** `origin`: this project replaces the autosaved one, which is kept as backup */
    save(json: string, origin?: Origin): Promise<void> {
        const job = this.last.catch(() => {}).then(() => this.write(json, origin))
        this.last = job
        return job
    }

    async load() { return (await read(this.file))?.json }

    async list(): Promise<Backup[]> {
        const list = await Promise.all((await this.names()).map(async name => {
            const saved = await read(path.join(this.dir, name))
            return saved && { name, changed: Number.parseInt(name), videos: saved.project.videoFiles?.length ?? 0, folder: saved.first.split(/[\\/]/).at(-2) ?? '' }
        }))
        return list.filter(b => !!b)
    }

    async loadBackup(name: string) { return NAME.test(name) ? (await read(path.join(this.dir, name)))?.json : undefined }

    /** newest first */
    private async names() {
        return (await readdir(this.dir).catch(() => [])).filter(n => NAME.test(n)).sort((a, b) => Number.parseInt(b) - Number.parseInt(a))
    }

    private async write(json: string, origin?: Origin) {
        const old = origin && await read(this.file)
        if (old && !(origin.file && JSON.stringify(JSON.parse(origin.file)) === JSON.stringify(old.project))) {
            await mkdir(this.dir, { recursive: true })
            const used = await this.names()
            let { changed } = old
            while (used.includes(`${changed}.json`)) changed++
            await writeFile(path.join(this.dir, `${changed}.json`), old.json)
        }
        // never leaves half a file behind
        await writeFile(`${this.file}.new`, json)
        await rename(`${this.file}.new`, this.file)
        if (!origin) return
        if (origin.backup && NAME.test(origin.backup)) await rm(path.join(this.dir, origin.backup), { force: true })
        for (const name of (await this.names()).slice(KEEP)) await rm(path.join(this.dir, name), { force: true })
    }
}

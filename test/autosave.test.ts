import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Autosave } from '../src/main/autosave'

let dir: string
beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'incyclist-autosave-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const project = (name: string, n = 0) => JSON.stringify({ version: 2, videoFiles: [`/rides/${name}/GH010001.MP4`], n })

test('another project keeps the unfinished one, going on with the same does not', async () => {
    const first = new Autosave(dir)
    await first.save(project('X'), {})
    await first.save(project('X', 1))
    expect(await first.list()).toEqual([])
    // restart, continue
    const second = new Autosave(dir)
    expect(await second.load()).toBe(project('X', 1))
    await second.save(project('X', 2))
    expect(await second.list()).toEqual([])
    // restart, other files; both changes are sent before the first is written
    const third = new Autosave(dir)
    await Promise.all([third.save(project('Y'), {}), third.save(project('Y', 1))])
    expect(await third.load()).toBe(project('Y', 1))
    const [backup, ...others] = await third.list()
    expect(others).toEqual([])
    expect(backup).toMatchObject({ videos: 1, folder: 'X' })
    expect(await third.loadBackup(backup.name)).toBe(project('X', 2))
    // back to X: it is the autosave again, Y is the backup
    await third.save(project('X', 3), { backup: backup.name })
    expect((await third.list()).map(b => b.folder)).toEqual(['Y'])
})

test('a project file that has been saved is no unfinished project', async () => {
    const a = new Autosave(dir)
    await a.save(project('X'), {})
    await a.save(project('X', 1), { file: JSON.stringify(JSON.parse(project('X')), null, 2) })
    expect(await a.list()).toEqual([])
    await a.save(project('Y'), { file: project('Y') })
    expect((await a.list()).map(b => b.folder)).toEqual(['X'])
})

test('keeps five, and damaged files do not matter', async () => {
    const a = new Autosave(dir)
    for (const name of 'ABCDEFGH') await a.save(project(name), {})
    expect((await a.list()).map(b => b.folder)).toEqual([...'GFEDC'])
    expect(readdirSync(path.join(dir, 'autosave-backups'))).toHaveLength(5)
    writeFileSync(path.join(dir, 'autosave-backups', (await a.list())[0].name), '{"videoFiles": ["/x')
    writeFileSync(path.join(dir, 'autosave.json'), 'nothing')
    const b = new Autosave(dir)
    expect(await b.load()).toBeUndefined()
    expect((await b.list()).map(x => x.folder)).toEqual([...'FEDC'])
    expect(await b.loadBackup('../autosave.json')).toBeUndefined()
    await b.save(project('Z'), {})
    expect(await b.load()).toBe(project('Z'))
})

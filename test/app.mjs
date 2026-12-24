// Starts the built app with an empty user folder, for the tests that drive the user interface
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import electron from 'electron'
import { _electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
export const data = path.resolve(process.env.TESTDATA ?? path.join(root, 'testdata'))

/** `run` gets everything that is needed to drive the app; screenshots go to the folder of the first argument */
export const withApp = async run => {
    const temp = mkdtempSync(path.join(os.tmpdir(), 'ivs-ui-'))
    const shots = path.resolve(process.argv[2] ?? path.join(temp, 'shots')), out = path.join(temp, 'export')
    mkdirSync(shots, { recursive: true }); mkdirSync(out)
    const app = await _electron.launch({ executablePath: process.env.APP ?? electron, args: [...(process.env.APP ? [] : [root]), `--user-data-dir=${path.join(temp, 'user')}`, '--lang=de'] })
    const page = await app.firstWindow()
    page.setDefaultTimeout(8000)
    const problems = []
    page.on('console', m => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()) })
    page.on('pageerror', e => problems.push(e.message))
    const shot = name => page.screenshot({ path: path.join(shots, `${name}.png`) })
    const check = (ok, text) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); if (!ok) process.exitCode = 1 }
    const canvas = () => page.locator('.canvas canvas').boundingBox()
    try {
        await page.evaluate(() => localStorage.setItem('lang', 'de'))
        await page.reload()
        await page.getByRole('button', { name: 'GPX-Datei wählen' }).waitFor()
        await run({
            app, page, temp, out, shot, check, canvas,
            /** files that the next dialog returns */
            answer: files => app.evaluate(({ dialog }, filePaths) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths }) }, files),
            /** button that is pressed in the following questions; `questions` returns what was asked since */
            decide: response => app.evaluate(({ dialog }, response) => { globalThis.asked = []; dialog.showMessageBox = async (_, o) => { globalThis.asked.push(`${o.message}\n${o.detail ?? ''}`); return { response } } }, response),
            questions: () => app.evaluate(() => globalThis.asked),
            tab: name => page.locator('nav').getByRole('button', { name }).click(),
            step: name => page.getByRole('tab', { name }).click(),
            button: name => page.getByRole('button', { name }).first(),
            /** as it is saved 1.5 s after the last change */
            project: () => page.evaluate(async () => { await new Promise(r => setTimeout(r, 1700)); return JSON.parse(await window.studio.loadAutosave()) }),
            select: async (from, to) => {
                const box = await canvas()
                await page.mouse.move(box.x + box.width * from, box.y + 150)
                await page.mouse.down()
                await page.mouse.move(box.x + box.width * to, box.y + 150, { steps: 5 })
                await page.mouse.up()
            }
        })
        check(!problems.length, `no errors in the console ${[...new Set(problems)].slice(0, 5).join(' | ')}`)
    }
    catch (err) { await shot('error'); console.error(err.message.split('\n').slice(0, 6).join('\n'), problems); process.exitCode = 1 }
    finally { await app.close(); if (process.argv[2]) console.log(`screenshots: ${shots}`); rmSync(temp, { recursive: true, force: true }) }
}

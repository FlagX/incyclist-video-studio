// Drives the built app with the test ride: TESTDATA=<folder> node test/ui.mjs [folder for screenshots]
import { mkdtempSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import electron from 'electron'
import { _electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const data = path.resolve(process.env.TESTDATA ?? path.join(root, 'testdata'))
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
const answer = files => app.evaluate(({ dialog }, filePaths) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths }) }, files)
const check = (ok, text) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); if (!ok) process.exitCode = 1 }
const tab = name => page.locator('nav').getByRole('button', { name, exact: true }).click()

try {
    await page.evaluate(() => localStorage.setItem('lang', 'de'))
    await page.reload()
    await page.getByText('GPX-Datei wählen').waitFor()
    await shot('1-start')

    await answer([path.join(data, 'activity_garmin.gpx')])
    await page.getByText('GPX-Datei wählen').click()
    await page.getByText('Testfahrt Marburg').waitFor()
    await answer(readdirSync(data).filter(f => f.endsWith('.MP4')).map(f => path.join(data, f)))
    await page.getByText('Videos wählen').click()
    await page.getByText('GH010043.MP4').first().waitFor()
    check(await page.locator('.panel .card', { hasText: '2 Dateien' }).count() === 1, 'chapters are joined')

    await tab('Sync')
    await page.getByText('Über Stopps und Bewegung').waitFor({ timeout: 90_000 })
    await shot('2-sync')

    await tab('Schnitte')
    check(await page.locator('.list .item').count() === 3, 'three traffic lights suggested')
    await page.locator('.list .item .link').first().click()
    await page.waitForTimeout(700)
    await shot('3-cuts')

    // playing jumps over the cut
    const time = () => page.locator('.controls output').innerText()
    const seconds = async () => { const [m, s] = (await time()).split(/\s/)[0].split(':').map(Number); return m * 60 + s }
    const before = await seconds()
    await page.keyboard.press('Space')
    await page.waitForTimeout(4500)
    await page.keyboard.press('Space')
    const after = await seconds()
    check(after - before > 28 && after - before < 60, `playback skips the traffic light (${before} s -> ${after} s in 4.5 s)`)

    await tab('Strecke')
    await shot('4-track')
    const [ground] = await page.evaluate(() => window.studio.terrain([{ t: 0, lat: 50.8021, lng: 8.7667 }]))
    check(ground.ele > 165 && ground.ele < 260, `terrain model: ${ground.ele.toFixed(0)} m at the Lahn in Marburg`)
    await page.getByText('Aufzeichnung + Geländemodell').click()
    await page.locator('input[name=ele]:checked').nth(0).waitFor()
    await page.getByText('Rückgängig').click()
    await tab('Abschnitte')
    await page.locator('.segment img').nth(1).waitFor({ timeout: 15_000 })
    check(await page.locator('.segment').count() === 2, 'two segments suggested')
    await page.getByText('Alles zeigen').click()

    // select a range, cut it, undo
    const box = await page.locator('.canvas canvas').boundingBox()
    await page.mouse.move(box.x + box.width * 0.17, box.y + 150)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.23, box.y + 150, { steps: 5 })
    await page.mouse.up()
    await shot('5-segments')
    await page.getByText('Herausschneiden').click()
    await tab('Schnitte')
    check(await page.locator('.list .item').count() === 4, 'manual cut added')
    await page.getByText('Rückgängig').click()
    check(await page.locator('.list .item').count() === 3, 'undo')

    // correct the position on the map
    await tab('Strecke')
    await page.getByText('Position auf der Karte verschieben').click()
    const bike = await page.locator('.bike').boundingBox()
    await page.mouse.move(bike.x + 9, bike.y + 9)
    await page.mouse.down()
    await page.mouse.move(bike.x + 40, bike.y - 10, { steps: 5 })
    await page.mouse.up()
    check(await page.getByText('Position verschoben').count() === 1, 'position moved on the map')
    await shot('6-move')
    await page.getByText('Fertig').click()
    await page.getByText('Rückgängig').click()

    await tab('Export')
    await page.locator('select').first().selectOption('720')
    await page.getByPlaceholder('DE').fill('DE')
    await answer([out])
    await page.getByText('Abschnitte exportieren').click()
    await page.waitForTimeout(3000)
    await shot('7-exporting')
    await page.getByText('Fertig!').waitFor({ timeout: 120_000 })
    await shot('8-exported')
    check(readdirSync(out).length === 6, `files: ${readdirSync(out).join(', ')}`)

    // open the autosaved project again
    await page.reload()
    await page.getByText('Fortsetzen').click()
    await tab('Abschnitte')
    await page.locator('.segment').nth(1).waitFor()
    check(true, 'unfinished project restored')
    check(!problems.length, `no errors in the console ${[...new Set(problems)].slice(0, 5).join(' | ')}`)
}
catch (err) { await shot('error'); console.error(err.message.split('\n').slice(0, 6).join('\n'), problems); process.exitCode = 1 }
finally { await app.close(); if (process.argv[2]) console.log(`screenshots: ${shots}`); rmSync(temp, { recursive: true, force: true }) }

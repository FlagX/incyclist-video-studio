// Drives the built app with the test ride: TESTDATA=<folder> node test/ui.mjs [folder for screenshots]
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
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
const tab = name => page.locator('nav').getByRole('button', { name }).click()
const step = name => page.getByRole('tab', { name }).click()
const button = name => page.getByRole('button', { name }).first()
const canvas = () => page.locator('.canvas canvas').boundingBox()
const project = () => page.evaluate(async () => { await new Promise(r => setTimeout(r, 1700)); return JSON.parse(await window.studio.loadAutosave()) })
const select = async (from, to) => {
    const box = await canvas()
    await page.mouse.move(box.x + box.width * from, box.y + 150)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * to, box.y + 150, { steps: 5 })
    await page.mouse.up()
}

try {
    await page.evaluate(() => localStorage.setItem('lang', 'de'))
    await page.reload()
    await button('GPX-Datei wählen').waitFor()
    await shot('1-start')

    // 1. a folder with everything in it, as it comes from the camera
    await answer([data])
    await button('Ordner wählen').click()
    await page.getByText('GH010043.MP4').first().waitFor()
    check(await page.getByText('Testfahrt Marburg').count() > 0, 'GPX in the folder is used')
    check(await page.locator('.panel .card', { hasText: '2 Dateien' }).count() === 1, 'chapters are joined')

    // 2. reference point: going on at once must not leave the videos where the clock puts them
    await button('Weiter: Referenzpunkt').click()
    await shot('2-sync-measuring')
    await page.getByText('Automatisch über Stopps und Bewegung abgeglichen').waitFor({ timeout: 90_000 })
    await shot('3-sync')
    const automatic = (await project()).sync
    await button('Stopp 1').click()
    await page.waitForTimeout(500)
    await button('Dieses Bild zuordnen').click()
    await shot('4-match')
    const chart = await canvas()
    await page.mouse.click(chart.x + chart.width * 0.7, chart.y + 120)
    await page.getByText('Referenzpunkt gesetzt').first().waitFor()
    const referenced = (await project()).sync
    check(referenced.references.length === 1, 'reference point set in the speed curve')
    await shot('5-reference')
    await button('Referenzpunkte verwerfen').click()
    const again = (await project()).sync
    check(!again.references.length && Math.abs(again.clockOffset - automatic.clockOffset) < 0.2, 'automatic matching gives the same result again')

    // 3. candidates
    await button('Weiter: Kandidaten').click()
    await page.locator('.candidate img').nth(1).waitFor({ timeout: 15_000 })
    check(await page.locator('.candidate').count() === 2, 'two candidates suggested')
    await shot('6-candidates')
    await button('Kandidat anlegen').click()
    check(await page.getByRole('tab', { name: 'Start/Ende' }).count() === 1, 'candidate from a recording')
    const edge = page.getByLabel('Start', { exact: true })
    await edge.fill('0:01:00')
    await edge.press('Enter')
    check(await edge.inputValue() === '1:00' || await edge.inputValue() === '0:01:00', `start typed in: ${await edge.inputValue()}`)
    await shot('7-range')
    await button('←').click()
    check(await page.locator('.candidate').count() === 3, 'three candidates')
    await page.locator('.candidate').filter({ hasNotText: '→' }).getByTitle('Löschen').first().waitFor()
    await button('Rückgängig').click()
    await button('Rückgängig').click()
    check(await page.locator('.candidate').count() === 2, 'undo')

    await page.locator('.candidate .open').first().click()
    await step('Stopps')
    const removed = () => page.locator('.toggle.on').count()
    const stops = await removed()
    check(stops >= 1, `${stops} stops of the candidate are removed`)
    await shot('8-stops')
    // one click in the timeline: exactly where the first one is drawn
    const target = await project()
    const c = target.candidates[0], cut = target.cuts.find(x => x.t0 > c.t0 && x.t1 < c.t1)
    const margin = (c.t1 - c.t0) * 0.04, view = { t0: c.t0 - margin, t1: c.t1 + margin }
    const box = await canvas()
    const px = t => box.x + (t - view.t0) / (view.t1 - view.t0) * box.width
    await page.mouse.click(px((cut.t0 + cut.t1) / 2), box.y + 76)
    check(await removed() === stops - 1, 'click in the timeline keeps the stop')
    await page.mouse.click(px((cut.t0 + cut.t1) / 2), box.y + 76)
    check(await removed() === stops, 'second click removes it again')
    await page.locator('.item.stop .link').first().click()
    await page.getByLabel('Cut-Marker').first().selectOption('yes')
    check(Object.values((await project()).markers).includes(true), 'cut marker set by hand')
    await page.locator('summary', { hasText: 'Filter' }).click()
    await page.getByLabel('Mindestdauer', { exact: true }).fill('9999')
    check(await page.locator('.item.stop .toggle').count() === 0, 'filter by duration')
    await button('Filter zurücksetzen').click()

    // playing jumps over the cut
    const seconds = async () => { const [m, s] = (await page.locator('.controls output').innerText()).split(/\s/)[0].split(':').map(Number); return m * 60 + s }
    await page.locator('.item.stop .link').first().click()
    await page.waitForTimeout(500)
    const before = await seconds()
    await page.keyboard.press('Space')
    await page.waitForTimeout(4500)
    await page.keyboard.press('Space')
    const after = await seconds()
    check(after - before > 28 && after - before < 60, `playback skips the traffic light (${before} s -> ${after} s in 4.5 s)`)

    // corrections
    await step('Strecke')
    await button('Kandidat zeigen').click()
    await select(0.3, 0.4)
    await shot('9-track')
    await button('Linear von Start bis Ende').click()
    await button('Glätten').click()
    check(await page.getByText('Geschwindigkeit linear').count() === 1 && await page.getByText('Profil geglättet').count() === 1, 'speed and elevation of a range corrected')
    await button('Rückgängig').click(); await button('Rückgängig').click()
    const [ground] = await page.evaluate(() => window.studio.terrain([{ t: 0, lat: 50.8021, lng: 8.7667 }]))
    check(ground.ele > 165 && ground.ele < 260, `terrain model: ${ground.ele.toFixed(0)} m at the Lahn in Marburg`)
    await button('Punkt auf der Karte verschieben').click()
    const bike = await page.locator('.bike').boundingBox()
    await page.mouse.move(bike.x + 9, bike.y + 9)
    await page.mouse.down()
    await page.mouse.move(bike.x + 40, bike.y - 10, { steps: 5 })
    await page.mouse.up()
    check(await page.getByText('Position verschoben').count() === 1, 'position moved on the map')
    await page.locator('.hint button').click()
    await button('Rückgängig').click()

    // a climb: marked where the gradient changes in the test ride
    await page.mouse.click(px(target.candidates[0].t0 + 170), box.y + 150)
    await button('Steigung beginnt hier').click()
    check(await page.locator('.item', { hasText: 'Steigung beginnt' }).count() === 1, 'start of a climb marked')
    await shot('9b-climb')
    await button('Rückgängig').click()

    // details
    await step('Angaben')
    await page.getByLabel('Titel').fill('Lahn & Ohm')
    check(await page.getByPlaceholder('DE').inputValue() === 'DE', 'country detected')
    await select(0.3, 0.5)
    await button('Auswahl als Segment').click()
    check(await page.getByLabel('Name', { exact: true }).count() === 1, 'segment added')
    await page.locator('img.preview').waitFor()
    await shot('10-details')

    // test view
    await step('Test & Export')
    await page.waitForTimeout(600)
    await button('4×').click()
    await button('Von Anfang an abspielen').click()
    await page.waitForTimeout(3000)
    await shot('11-test')
    const rate = await page.evaluate(() => document.querySelector('video').playbackRate)
    await button('Anhalten').click()
    check(rate === 4, 'test runs at 4x')
    const profile = await canvas()
    const distance = () => page.locator('.numbers b').first().innerText()
    const far = await distance()
    await page.mouse.click(profile.x + profile.width * 0.8, profile.y + 60)
    check(await distance() !== far, `click in the profile: ${far} -> ${await distance()}`)

    await button('←').click()
    await page.getByLabel('Auflösung').selectOption('720')
    await answer([out])
    await button('2 Kandidaten exportieren').click()
    await page.waitForTimeout(2500)
    await shot('12-exporting')
    await page.getByText('Fertig!').waitFor({ timeout: 120_000 })
    await shot('13-exported')
    const files = readdirSync(out)
    check(files.length === 8 && files.includes('DE_Lahn_Ohm.xml'), `files: ${files.join(', ')}`)
    const xml = readFileSync(path.join(out, 'DE_Lahn_Ohm.xml'), 'utf8')
    check(['<gpx-import>', '<title>Lahn &amp; Ohm</title>', '<next-video>', '<cut time=', '<segment name='].every(s => xml.includes(s)), 'gpx-import with title, next-video, cuts and segments')

    // open the autosaved project again
    await page.waitForTimeout(1700)
    await page.reload()
    await button('Fortsetzen').click()
    await tab('Kandidaten')
    await page.locator('.candidate').nth(1).waitFor()
    check(await page.getByText('Lahn & Ohm').count() > 0, 'unfinished project restored')

    // nothing German is left in English
    await button('English').click()
    const german = []
    const look = async where => { const text = await page.locator('body').innerText(); const m = text.match(/.*([äöüß]|\b(und|der|die|das|nicht|Schnitt|Stopp|Strecke|Kandidat|Bild)\b).*/); if (m) german.push(`${where}: ${m[0]}`) }
    for (const name of ['Load', 'Reference point', 'Candidates']) { await tab(name); await look(name) }
    await page.locator('.candidate .open').first().click()
    for (const name of ['Start/end', 'Stops', 'Track', 'Details', 'Test & export']) { await step(name); await page.evaluate(() => document.querySelectorAll('details').forEach(d => { d.open = true })); await look(name) }
    await shot('14-english')
    check(!german.length, `English complete ${german.join(' | ')}`)
    check(!problems.length, `no errors in the console ${[...new Set(problems)].slice(0, 5).join(' | ')}`)
}
catch (err) { await shot('error'); console.error(err.message.split('\n').slice(0, 6).join('\n'), problems); process.exitCode = 1 }
finally { await app.close(); if (process.argv[2]) console.log(`screenshots: ${shots}`); rmSync(temp, { recursive: true, force: true }) }

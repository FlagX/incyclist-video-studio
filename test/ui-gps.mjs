// Drives the built app with a real recording that has GPS: GOPRO_SAMPLES=<folder> node test/ui-gps.mjs [folder for screenshots]
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { data, withApp } from './app.mjs'

const folder = path.resolve(process.env.GOPRO_SAMPLES ?? path.join(data, 'gopro'))
const samples = existsSync(folder) ? readdirSync(folder).filter(f => /\.mp4$/i.test(f)).map(f => path.join(folder, f)) : []
if (!samples.length) { console.log(`skipped: no videos in ${folder}`); process.exit() }

await withApp(async ({ page, temp, shot, check, answer, tab, button, project }) => {
    // the GPX of a bike computer that was there as well, on for a minute longer at both ends
    const { recordings } = await page.evaluate(f => window.studio.scan(f), samples)
    const rec = recordings.filter(r => r.gpsStart !== undefined && r.gps?.length).sort((a, b) => b.duration - a.duration)[0], sample = rec.chapters[0].path
    console.log(`     ${path.basename(sample)}: ${rec.duration.toFixed(0)} s, ${rec.gps.length} positions`)
    const fixes = rec.gps, first = fixes[0], last = fixes.at(-1)
    const gpx = async (name, lat) => {
        const points = Array.from({ length: Math.ceil(rec.duration) + 120 }, (_, i) => {
            const t = i - 60, p = fixes.find(p => p.t >= t) ?? last, away = t < first.t ? first.t - t : t > last.t ? t - last.t : 0
            return `<trkpt lat="${p.lat + lat + (t < first.t ? -1 : 1) * away * 5e-5}" lon="${p.lng}"><ele>100</ele><time>${new Date((rec.gpsStart + t) * 1000).toISOString()}</time></trkpt>`
        })
        const file = path.join(temp, name)
        writeFileSync(file, `<gpx version="1.1"><trk><name>${name}</name><trkseg>${points.join('')}</trkseg></trk></gpx>`)
        await answer([file])
        await button('GPX-Datei').click()
        await page.locator('.panel .card strong', { hasText: name }).first().waitFor()
    }
    await answer([sample]); await button('Einzelne Dateien').click()
    await page.getByText('GPS der Kamera gefunden').waitFor()
    await gpx('fits.gpx', 0)
    await page.getByText('Über das GPS der Kamera abgeglichen').waitFor()
    const optional = page.locator('nav').getByText('optional')
    check(await optional.count() === 1 && await button('Weiter: Referenzpunkt').count() === 0, 'certain match: the reference point is optional')
    await shot('g1-certain')
    await button('Weiter: Videos').click()
    check(await page.locator('nav .active').innerText().then(s => s.includes('Videos')), 'next goes directly to the videos')
    await tab('Referenzpunkt')
    check(await button('Dieses Bild zuordnen').count() === 1, 'the reference point can still be set')

    // the same time, but on another road: ask for a reference point
    await tab('Einlesen')
    await gpx('elsewhere.gpx', 0.05)
    await button('Weiter: Referenzpunkt').waitFor()
    check(await optional.count() === 0, 'other road: the reference point is needed')
    await button('Weiter: Referenzpunkt').click()
    await page.getByText('Bitte einen Referenzpunkt setzen').waitFor()
    await shot('g2-other-road')

    // moved by the user: that stays, but it is not certain for another file any more
    await tab('Einlesen')
    await gpx('again.gpx', 0)
    await page.getByText('Über das GPS der Kamera abgeglichen').waitFor()
    await tab('Referenzpunkt')
    await page.locator('summary', { hasText: 'Fein verschieben' }).click()
    await page.getByRole('button', { name: '+1', exact: true }).first().click()
    const { nudge } = (await project()).sync
    await tab('Einlesen')
    await gpx('elsewhere.gpx', 0.05)
    await button('Weiter: Referenzpunkt').waitFor()
    check((await project()).sync.nudge === nudge, 'the shift of the user stays with another GPX, and is not called certain')
})

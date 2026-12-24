// Drives the built app: marking videos, questions before something is lost, unfinished projects. TESTDATA=<folder> node test/ui-videos.mjs [folder for screenshots]
import { copyFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { data, withApp } from './app.mjs'

await withApp(async ({ page, temp, shot, check, canvas, answer, decide, questions, tab, step, button, project }) => {
    const cards = page.locator('.candidate'), item = name => page.getByRole('menuitem', { name })
    const load = async folder => {
        await answer([folder])
        await button('Ordner wählen').click()
        await page.getByText('GH010043.MP4').first().waitFor()
        await tab('Videos')
        await cards.nth(1).waitFor({ timeout: 90_000 })
    }
    await load(data)

    // two videos with the buttons only
    const start = page.locator('.controls').getByRole('button', { name: 'Video hier starten' }), end = page.locator('.controls').getByRole('button', { name: 'Video hier beenden' })
    const at = async part => { const b = await canvas(); await page.mouse.click(b.x + b.width * part, b.y + 150) }
    check(await end.isDisabled(), 'no end without a start')
    await at(0.1); await start.click()
    await at(0.05); await end.click()
    check(await page.getByText('Diese Stelle liegt vor dem Start').count() === 1 && await cards.count() === 2, 'an end before the start is explained')
    await page.locator('.messages .close').first().click()
    await at(0.2)
    await shot('v1-started')
    await end.click()
    check(await cards.count() === 3 && await page.locator('.started').count() === 0, 'video created with the buttons, the overview stays open')
    await at(0.6); await start.click(); await at(0.7); await end.click()
    check(await cards.count() === 4, 'a second one')
    check(await button('2 Videos exportieren').count() === 1, 'the suggestions are not exported any more')
    await shot('v2-two')
    await button('Rückgängig').click()
    check(await cards.count() === 3, 'one step of undo')
    await start.click(); await page.keyboard.press('Escape')
    check(await page.locator('.started').count() === 0, 'escape discards the started video')

    // the same with a right-click: timeline, map, picture
    const chart = await canvas()
    await page.mouse.click(chart.x + chart.width * 0.3, chart.y + 150, { button: 'right' })
    check(await item('Video hier beenden').isDisabled(), 'menu in the timeline')
    await shot('v3-menu')
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('Enter')
    check(await page.locator('.started').count() === 1, 'the menu works with the keyboard')
    await page.mouse.click(chart.x + chart.width * 0.4, chart.y + 150, { button: 'right' })
    await item('Video hier beenden').click()
    check(await cards.count() === 4, 'video created in the timeline')
    await at(0.45)
    await page.locator('.screen').click({ button: 'right', position: { x: 60, y: 60 } })
    check(await item('Bild an dieser Stelle zeigen').count() === 0, 'menu in the picture')
    await item('Video hier starten').click()
    await at(0.55)
    const bike = await page.locator('.bike').boundingBox()
    await page.mouse.click(bike.x + 9, bike.y + 9, { button: 'right' })
    await item('Video hier beenden').click()
    check(await cards.count() === 5, 'video started in the picture and ended on the map')

    // an open video: the same commands move its edges
    await cards.nth(1).locator('.open').click()
    const field = page.getByLabel('Ende', { exact: true }), before = await field.inputValue()
    await at(0.6); await end.click()
    check(await field.inputValue() !== before, `end of the open video moved: ${before} -> ${await field.inputValue()}`)
    await page.waitForTimeout(800)
    await shot('v4-open')
    await button('←').click()

    // deleting a stop by key
    const stops = async () => (await project()).cuts.length, count = await stops()
    await cards.filter({ hasNotText: 'Nichts gefilmt' }).last().locator('.open').click()
    await step('Stopps')
    await page.locator('.item.stop .link').first().click()
    await page.keyboard.press('Backspace')
    check(await stops() === count - 1, 'stop deleted by key')
    await page.locator('.messages').getByRole('button', { name: 'Rückgängig' }).click()
    check(await stops() === count, 'and brought back')
    await button('←').click()

    // suggesting again asks first
    const all = await cards.count()
    await decide(1); await button('Ein Video pro Aufnahme').click(); await page.waitForTimeout(300)
    check((await questions())[0].includes(`Alle ${all} Videos`) && await cards.count() === all, `asks before replacing: ${(await questions())[0].replace('\n', ' ')}`)
    await decide(0); await button('Ein Video pro Aufnahme').click(); await page.waitForTimeout(300)
    check(await cards.count() === 2, 'suggestions replace all')
    await button('Videos von etwa 30 min').click(); await page.waitForTimeout(300)
    check(await cards.count() === 2, 'videos of about 30 min: the ride is shorter and the camera was off once')
    await button('Rückgängig').click()
    await button('Rückgängig').click()
    check(await cards.count() === all, 'undo brings the videos back')

    // a new project while the previews of the same videos, from another folder, are being created
    const other = path.join(temp, 'Andere Fahrt')
    mkdirSync(other)
    for (const f of ['GH010042.MP4', 'GH020042.MP4', 'GH010043.MP4', 'activity_garmin.gpx']) copyFileSync(path.join(data, f), path.join(other, f))
    await button('Neues Projekt').click()
    await page.getByText('Es gibt ein nicht abgeschlossenes Projekt.').waitFor()
    await answer([other]); await button('Ordner wählen').click()
    await page.getByText('GH010043.MP4').first().waitFor()
    check(await page.locator('.panel progress').count() > 0, 'previews are being created')
    await button('Neues Projekt').click()
    await page.waitForTimeout(4000)
    check(await page.locator('.panel .card').count() === 0 && await button('Neues Projekt').isDisabled(), 'new project stays empty')

    // the first project can still be opened
    await load(other)
    check((await project()).videoFiles[0].startsWith(data), 'loading alone does not replace the unfinished project')
    await at(0.1); await start.click(); await at(0.2); await end.click()
    check((await project()).videoFiles[0].startsWith(other), 'the first change does')
    await page.reload()
    await page.getByText('Frühere, nicht abgeschlossene Projekte').waitFor()
    await shot('v5-start')
    const earlier = page.locator('.item', { hasText: '3 Aufnahmedateien' })
    check(await earlier.count() === 1, `earlier project: ${(await earlier.first().innerText()).replace('\n', ' · ')}`)
    await earlier.getByRole('button').click()
    await page.getByText('GH010043.MP4').first().waitFor()
    await tab('Videos')
    check(await cards.count() === all, 'the earlier project is complete')
})

import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { locate } from '../../core/job'
import { totalLength } from '../../core/intervals'
import { findJumps, keptIntervals } from '../../core/suggest'
import { recordingStart } from '../../core/sync'
import type { ElevationSource, ExportSettings, Segment } from '../../core/types'
import { clock, duration, km, num, t } from './i18n'
import {
    addFiles, currentSample, edit, endGroup, loadTerrain, notify, removeItem, removeRecording, runExport, seek, setView, suggestNewCuts, suggestNewSegments,
    synchronise, updateCut, updateSegment, useStudio
} from './store'

const Slider = ({ label, value, min, max, step = 1, unit, onChange }: { label: string, value: number, min: number, max: number, step?: number, unit: string, onChange: (v: number) => void }) =>
    <label className="slider"><span>{label}<b>{num(value, step < 1 ? 1 : 0)} {unit}</b></span>
        <input type="range" {...{ value, min, max, step }} onChange={e => onChange(Number(e.target.value))} onPointerUp={endGroup} /></label>

const Info = ({ children, kind = 'info' }: { children: ReactNode, kind?: 'info' | 'warn' | 'good' }) => <p className={`info ${kind}`}>{children}</p>

export const FilesPanel = () => {
    const { recordings, media, track, rideName, project } = useStudio()
    const videos = async () => addFiles(await window.studio.chooseVideos())
    const gpx = async () => { const f = await window.studio.chooseGpx(); if (f) await addFiles([f]) }
    return <>
        <h2>{t('GPS-Aufzeichnung', 'GPS recording')}</h2>
        {track
            ? <div className="card"><strong>{rideName}</strong><small>{km(track.stats.distance)} · {clock(track.t0)} – {clock(track.t1)}</small></div>
            : <p className="muted">{t('Die aufgezeichnete Fahrt, als GPX aus Garmin Connect exportiert.', 'The recorded ride, exported as GPX from Garmin Connect.')}</p>}
        <button className={track ? '' : 'primary'} onClick={gpx}>{track ? t('Andere GPX-Datei …', 'Other GPX file …') : t('GPX-Datei wählen …', 'Choose GPX file …')}</button>

        <h2>{t('Videos', 'Videos')}</h2>
        {recordings.map(r => {
            const progress = r.chapters.reduce((s, c) => s + (media[c.path]?.progress ?? 0), 0) / r.chapters.length
            const c = r.chapters[0]
            return <div className="card" key={r.id}>
                <strong>{r.name}</strong><button className="close" title={t('Entfernen', 'Remove')} onClick={() => removeRecording(r.id)}>×</button>
                <small>{duration(r.duration)} · {c.width}×{c.height} · {num(c.fps)} fps{r.chapters.length > 1 && ` · ${r.chapters.length} ${t('Dateien', 'files')}`}</small>
                <small>{r.gpsStart !== undefined ? t('GPS der Kamera gefunden', 'Camera GPS found') : t('ohne GPS', 'no GPS')}{r.motion?.source === 'accelerometer' && ` · ${t('Bewegungssensor', 'motion sensor')}`}</small>
                {progress < 1 && <progress value={progress} title={t('Vorschau-Video wird erstellt', 'Creating preview video')} />}
            </div>
        })}
        {!recordings.length && <p className="muted">{t('Alle Dateien der Fahrt auf einmal wählen. Geteilte GoPro-Aufnahmen (GH01…, GH02…) werden automatisch zusammengesetzt.', 'Choose all files of the ride at once. Split GoPro recordings (GH01…, GH02…) are joined automatically.')}</p>}
        <button className={recordings.length ? '' : 'primary'} onClick={videos}>{recordings.length ? t('Weitere Videos …', 'More videos …') : t('Videos wählen …', 'Choose videos …')}</button>
        {!project.gpxFile && !recordings.length && <p className="muted">{t('Dateien können auch in das Fenster gezogen werden.', 'You can also drop files onto the window.')}</p>}
    </>
}

export const SyncPanel = () => {
    const { recordings, project: { sync }, syncInfo, track, time, media, tool } = useStudio()
    const waiting = recordings.some(r => r.gpsStart === undefined && !r.motion) && !recordings.some(r => r.gpsStart !== undefined)
    if (!track || !recordings.length) return <Info>{t('Zuerst GPX und Videos laden.', 'Load GPX and videos first.')}</Info>
    const shift = (d: number) => edit({ sync: { ...sync, nudge: Math.round((sync.nudge + d) * 10) / 10 } }, 'nudge')
    const adjust = (id: string, d: number) => edit({ sync: { ...sync, adjust: { ...sync.adjust, [id]: Math.round(((sync.adjust[id] ?? 0) + d) * 10) / 10 } } }, `adjust-${id}`)
    const outside = recordings.filter(r => { const s = recordingStart(r, sync); return s + r.duration < track.t0 || s > track.t1 })
    return <>
        <h2>{t('Video und GPS abgleichen', 'Align video and GPS')}</h2>
        {syncInfo && <Info kind={syncInfo.confidence >= 0.5 ? 'good' : 'warn'}>{{
            gps: t('Über das GPS der Kamera synchronisiert.', 'Synchronised by the GPS of the camera.'),
            motion: t('Über Stopps und Bewegung im Video synchronisiert.', 'Synchronised by stops and motion in the video.'),
            clock: t('Nur nach der Uhr der Kamera synchronisiert.', 'Synchronised by the camera clock only.'),
            none: t('Automatisch war keine Zuordnung möglich.', 'Could not be matched automatically.')
        }[syncInfo.method]} {syncInfo.confidence < 0.5 && t('Bitte prüfen und unten anpassen.', 'Please check and adjust below.')}</Info>}
        {waiting && <Info>{t('Die Bewegung im Video wird noch analysiert …', 'Still analysing the motion in the video …')} {num(recordings.flatMap(r => r.chapters).reduce((s, c, _, a) => s + (media[c.path]?.progress ?? 0) / a.length, 0) * 100)} %</Info>}
        {outside.length > 0 && <Info kind="warn">{t('Außerhalb der Fahrt', 'Outside of the ride')}: {outside.map(r => r.name).join(', ')}</Info>}
        <button onClick={synchronise}>{t('Automatisch synchronisieren', 'Synchronise automatically')}</button>

        <h3>{t('Genau prüfen', 'Check precisely')}</h3>
        <p className="muted">{t('Im Video an eine markante Stelle gehen (Kreuzung, Brücke, Anhalten) und die Stelle auf der Karte anklicken.', 'Go to a distinctive place in the video (junction, bridge, a stop) and click that place on the map.')}</p>
        <button className={tool === 'match' ? 'active' : 'primary'} disabled={!locate(useStudio.getState().placements, time)} onClick={() => useStudio.setState({ tool: tool === 'match' ? 'select' : 'match', playing: false })}>
            {t('Dieses Bild auf der Karte zeigen', 'Show this picture on the map')}</button>

        <h3>{t('Alle Videos verschieben', 'Shift all videos')}</h3>
        <div className="row">{[-10, -1, -0.1, 0.1, 1, 10].map(d => <button key={d} onClick={() => shift(d)}>{d > 0 ? '+' : '−'}{num(Math.abs(d), Math.abs(d) < 1 ? 1 : 0)}</button>)}<span>s</span></div>

        <h3>{t('Einzelne Videos', 'Single videos')}</h3>
        {recordings.map(r => <div className="card" key={r.id}>
            <strong>{r.name}</strong><small>{clock(recordingStart(r, sync))} · {num(sync.adjust[r.id] ?? 0, 1)} s</small>
            <div className="row">{[-1, -0.1, 0.1, 1].map(d => <button key={d} onClick={() => adjust(r.id, d)}>{d > 0 ? '+' : '−'}{num(Math.abs(d), Math.abs(d) < 1 ? 1 : 0)}</button>)}
                <button onClick={() => seek(recordingStart(r, sync), true)}>{t('Zum Anfang', 'Go to start')}</button></div>
        </div>)}
    </>
}

export const TrackPanel = () => {
    const { track, project, tool, terrain } = useStudio()
    if (!track) return <Info>{t('Zuerst eine GPX-Datei laden.', 'Load a GPX file first.')}</Info>
    const { stats } = track, s = project.track
    const set = (change: Partial<typeof s>, group?: string) => edit({ track: { ...s, ...change } }, group)
    const source = async (eleSource: ElevationSource) => {
        if (eleSource !== 'recorded' && !terrain && !await loadTerrain()) return
        set({ eleSource })
    }
    const names = { move: t('Position verschoben', 'Position moved'), straight: t('GPS begradigt', 'GPS straightened'), 'ele-linear': t('Höhe linear', 'Linear elevation'), 'ele-shift': t('Höhe geändert', 'Elevation changed') }
    return <>
        <h2>{t('Strecke bereinigen', 'Clean up the track')}</h2>
        <table><thead><tr><th /><th>{t('Aufzeichnung', 'Recording')}</th><th>{t('Bereinigt', 'Cleaned')}</th></tr></thead><tbody>
            <tr><td>{t('Distanz', 'Distance')}</td><td>{km(stats.rawDistance)}</td><td>{km(stats.distance)}</td></tr>
            <tr><td>{t('Anstieg', 'Ascent')}</td><td>{num(stats.rawAscent)} m</td><td>{num(stats.ascent)} m</td></tr>
            <tr><td>{t('GPS-Ausreißer', 'GPS outliers')}</td><td>{stats.outliers}</td><td>0</td></tr>
        </tbody></table>
        <Slider label={t('GPS-Glättung', 'GPS smoothing')} value={s.gpsNoise} min={1} max={15} unit="m" onChange={gpsNoise => set({ gpsNoise }, 'gps')} />
        <Slider label={t('Höhen-Glättung', 'Elevation smoothing')} value={s.eleSmoothing} min={20} max={400} step={10} unit="m" onChange={eleSmoothing => set({ eleSmoothing }, 'ele')} />
        <h3>{t('Höhe', 'Elevation')}</h3>
        {([['recorded', t('Aus der Aufzeichnung', 'From the recording')], ['combined', t('Aufzeichnung + Geländemodell', 'Recording + terrain model')], ['terrain', t('Nur Geländemodell', 'Terrain model only')]] as const).map(([id, label]) =>
            <label key={id} className="radio"><input type="radio" name="ele" disabled={id === 'combined' && !stats.hasElevation} checked={s.eleSource === id} onChange={() => source(id)} />{label}</label>)}
        <p className="muted">{t('Für das Geländemodell werden Höhenkacheln der Umgebung aus dem Internet geladen (AWS Terrain Tiles).', 'The terrain model loads elevation tiles of the area from the internet (AWS Terrain Tiles).')}</p>
        <h3>{t('Korrekturen', 'Corrections')}</h3>
        <button className={tool === 'move' ? 'active' : ''} onClick={() => useStudio.setState({ tool: tool === 'move' ? 'select' : 'move', playing: false })}>{t('Position auf der Karte verschieben', 'Move position on the map')}</button>
        <p className="muted">{t('Weitere Korrekturen: Bereich in der Zeitleiste auswählen.', 'More corrections: select a range in the timeline.')}</p>
        {project.corrections.map(c => {
            const at = 't' in c ? c.t : c.t0
            return <div className="item" key={c.id}><button className="link" onClick={() => seek(at, true)}>{names[c.kind]}<small>{clock(at)}{c.kind === 'ele-shift' && ` · ${c.delta > 0 ? '+' : ''}${c.delta} m`}</small></button><button className="close" onClick={() => removeItem(c.id)}>×</button></div>
        })}
    </>
}

export const CutsPanel = () => {
    const { track, project, selectedId } = useStudio()
    if (!track) return <Info>{t('Zuerst GPX und Videos laden.', 'Load GPX and videos first.')}</Info>
    const { stops, cuts } = project
    const set = (change: Partial<typeof stops>) => edit({ stops: { ...stops, ...change } }, 'stops')
    const active = cuts.filter(c => c.enabled)
    return <>
        <h2>{t('Schnitte', 'Cuts')}</h2>
        <p className="muted">{t('Pausen, in denen die Kamera aus war, fallen automatisch weg. Stopps an Ampeln werden hier vorgeschlagen.', 'Breaks with the camera switched off are left out automatically. Stops at traffic lights are suggested here.')}</p>
        <p><strong>{active.length}</strong> {t('Schnitte entfernen', 'cuts remove')} <strong>{duration(totalLength(active))}</strong></p>
        <div className="list">{cuts.map(c => <div className={`item ${c.id === selectedId ? 'selected' : ''}`} key={c.id}>
            <input type="checkbox" checked={c.enabled} aria-label={t('Schnitt anwenden', 'Apply cut')} onChange={e => updateCut(c.id, { enabled: e.target.checked })} />
            <button className="link" onClick={() => { useStudio.setState({ selectedId: c.id }); seek(c.t0 - 2); setView({ t0: c.t0 - 60, t1: c.t1 + 60 }) }}>
                {c.source === 'stop' ? t('Stopp', 'Stop') : t('Manuell', 'Manual')} {km(currentSample(track, c.t0)!.dist)}<small>{clock(c.t0)} · {duration(c.t1 - c.t0)}</small></button>
            <button className="close" onClick={() => removeItem(c.id)}>×</button>
        </div>)}</div>
        <h3>{t('Vorschläge', 'Suggestions')}</h3>
        <Slider label={t('Stillstand unter', 'Standing below')} value={stops.stopSpeed} min={1} max={8} step={0.5} unit="km/h" onChange={stopSpeed => set({ stopSpeed, slowSpeed: Math.max(stops.slowSpeed, stopSpeed) })} />
        <Slider label={t('Schnitt erweitern bis', 'Extend the cut up to')} value={stops.slowSpeed} min={3} max={20} step={0.5} unit="km/h" onChange={slowSpeed => set({ slowSpeed: Math.max(slowSpeed, stops.stopSpeed) })} />
        <Slider label={t('Mindestdauer', 'Minimum duration')} value={stops.minDuration} min={1} max={30} unit="s" onChange={minDuration => set({ minDuration })} />
        <button onClick={suggestNewCuts}>{t('Stopps neu suchen', 'Search stops again')}</button>
    </>
}

const useSegmentInfo = (s: Segment) => {
    const { track, placements, project: { cuts } } = useStudio()
    return useMemo(() => {
        if (!track) return undefined
        const kept = keptIntervals(s, placements, cuts)
        return {
            kept, duration: totalLength(kept), jumps: findJumps(kept, track, 50),
            distance: kept.reduce((sum, k) => sum + currentSample(track, k.t1)!.dist - currentSample(track, k.t0)!.dist, 0)
        }
    }, [track, placements, cuts, s.t0, s.t1])
}

const SegmentCard = ({ segment: s, last }: { segment: Segment, last: boolean }) => {
    const { placements, selectedId, time, project: { exportSettings } } = useStudio()
    const info = useSegmentInfo(s)
    const [picture, setPicture] = useState<string>()
    const at = locate(placements, s.previewT)

    useEffect(() => {
        if (!at) { setPicture(undefined); return }
        let active = true
        const timer = setTimeout(() => window.studio.thumbnail(at.chapter.path, at.time).then(p => { if (active) setPicture(p) }, () => { if (active) setPicture(undefined) }), 300)
        return () => { active = false; clearTimeout(timer) }
    }, [at?.chapter.path, at?.time])

    const inside = time >= s.t0 && time <= s.t1 && locate(placements, time)
    return <div className={`card segment ${s.id === selectedId ? 'selected' : ''} ${s.enabled ? '' : 'disabled'}`}>
        <div className="row"><input type="checkbox" checked={s.enabled} aria-label={t('Exportieren', 'Export')} onChange={e => updateSegment(s.id, { enabled: e.target.checked })} />
            <input className="name" value={s.name} aria-label={t('Name', 'Name')} onChange={e => updateSegment(s.id, { name: e.target.value }, `name-${s.id}`)} onBlur={endGroup} />
            <button className="close static" title={t('Löschen', 'Delete')} onClick={() => removeItem(s.id)}>×</button></div>
        {picture ? <img src={picture} alt={t('Vorschaubild', 'Preview')} onClick={() => seek(s.previewT, true)} /> : <div className="noimage">{t('Kein Vorschaubild', 'No preview image')}</div>}
        {info && <small>{km(info.distance)} · {duration(info.duration)} · {info.kept.length === 2 ? t('1 Schnitt', '1 cut') : `${Math.max(0, info.kept.length - 1)} ${t('Schnitte', 'cuts')}`}</small>}
        {info && !info.kept.length && <Info kind="warn">{t('Hier gibt es kein Video.', 'There is no video here.')}</Info>}
        {info?.jumps.map(j => <Info key={j.t0} kind="warn">{t('Sprung um', 'Jump of')} {num(j.distance)} m <button className="link inline" onClick={() => { seek(j.t0 - 3, true) }}>{clock(j.t0)}</button></Info>)}
        <div className="row wrap">
            <button disabled={!inside} onClick={() => updateSegment(s.id, { t0: Math.min(time, s.t1 - 5) })}>{t('Start hier', 'Start here')}</button>
            <button disabled={!inside} onClick={() => updateSegment(s.id, { t1: Math.max(time, s.t0 + 5) })}>{t('Ende hier', 'End here')}</button>
            <button disabled={!inside} onClick={() => updateSegment(s.id, { previewT: time })}>{t('Bild als Vorschau', 'Use picture as preview')}</button>
            <button onClick={() => { useStudio.setState({ selectedId: s.id }); setView(s); seek(s.t0) }}>{t('Zeigen', 'Show')}</button>
        </div>
        {exportSettings.chain && !last && s.enabled && <small className="chain">↓ {t('danach Next-Video', 'followed by next video')}</small>}
    </div>
}

export const SegmentsPanel = () => {
    const { track, project: { segments, exportSettings } } = useStudio()
    if (!track) return <Info>{t('Zuerst GPX und Videos laden.', 'Load GPX and videos first.')}</Info>
    const last = segments.findLast(s => s.enabled)?.id
    const settings = (change: Partial<ExportSettings>) => edit({ exportSettings: { ...exportSettings, ...change } })
    return <>
        <h2>{t('Abschnitte', 'Segments')}</h2>
        <p className="muted">{t('Jeder Abschnitt wird ein eigenes Video. Neue Abschnitte: Bereich in der Zeitleiste auswählen.', 'Every segment becomes a video of its own. New segments: select a range in the timeline.')}</p>
        {segments.map(s => <SegmentCard key={s.id} segment={s} last={s.id === last} />)}
        <button onClick={suggestNewSegments}>{segments.length ? t('Neu vorschlagen (ersetzt alle)', 'Suggest again (replaces all)') : t('Abschnitte vorschlagen', 'Suggest segments')}</button>
        <h3>Next-Video</h3>
        <label className="radio"><input type="checkbox" checked={exportSettings.chain} onChange={e => settings({ chain: e.target.checked })} />{t('Abschnitte verketten', 'Chain the segments')}</label>
        <label className="radio"><input type="checkbox" disabled={!exportSettings.chain} checked={exportSettings.loop} onChange={e => settings({ loop: e.target.checked })} />{t('Nach dem letzten wieder von vorn', 'Start again after the last one')}</label>
    </>
}

export const ExportPanel = () => {
    const { project, exportProgress: p, exported, track, placements } = useStudio()
    const s = project.exportSettings, segments = project.segments.filter(s => s.enabled)
    const set = (change: Partial<ExportSettings>, group?: string) => edit({ exportSettings: { ...s, ...change } }, group)
    const source = placements[0]?.rec.chapters[0]
    const wide = source && Math.abs(source.width / source.height - 16 / 9) > 0.02
    const start = () => /^([A-Z]{2})?$/.test(s.country) ? runExport() : notify(t('Das Land muss aus zwei Buchstaben bestehen, z.B. DE', 'The country must have two letters, e.g. DE'))
    return <>
        <h2>Export</h2>
        <fieldset disabled={!!p}>
            <label className="field">{t('Auflösung', 'Resolution')}<select value={s.height} onChange={e => set({ height: Number(e.target.value) as ExportSettings['height'] })}>
                {[720, 1080, 1440, 2160].map(h => <option key={h} value={h}>{h === 2160 ? '4K (2160p)' : `${h}p`}</option>)}</select></label>
            <label className="field">{t('Qualität', 'Quality')}<select value={s.quality} onChange={e => set({ quality: e.target.value as ExportSettings['quality'] })}>
                <option value="small">{t('Kleine Datei', 'Small file')}</option><option value="normal">Normal</option><option value="high">{t('Hoch', 'High')}</option></select></label>
            <label className="field">{t('Berechnung', 'Encoding')}<select value={s.encoder} onChange={e => set({ encoder: e.target.value as ExportSettings['encoder'] })}>
                <option value="software">{t('Software (beste Qualität)', 'Software (best quality)')}</option><option value="hardware">{t('Grafikkarte (schneller)', 'Graphics card (faster)')}</option></select></label>
            {wide && <label className="radio"><input type="checkbox" checked={s.cropTo16x9} onChange={e => set({ cropTo16x9: e.target.checked })} />{t('Auf 16:9 zuschneiden', 'Crop to 16:9')}</label>}
            <label className="field">{t('Land', 'Country')}<input value={s.country} maxLength={2} placeholder="DE" onChange={e => set({ country: e.target.value.toUpperCase() }, 'country')} /></label>
            <label className="field column">{t('Beschreibung', 'Description')}<textarea rows={3} value={s.description} onChange={e => set({ description: e.target.value }, 'description')} /></label>
            <label className="radio"><input type="checkbox" checked={s.writeGpx} onChange={e => set({ writeGpx: e.target.checked })} />{t('Zusätzlich bereinigte GPX-Datei', 'Also write the cleaned GPX file')}</label>
        </fieldset>
        {p
            ? <><progress value={(p.segment + p.progress) / p.total} /><p>{t('Abschnitt', 'Segment')} {p.segment + 1}/{p.total} · {p.step === 'video' ? `${num(p.progress * 100)} %` : t('wird fertiggestellt', 'finishing')}</p>
                <button onClick={() => window.studio.cancelExport()}>{t('Abbrechen', 'Cancel')}</button></>
            : <button className="primary" disabled={!segments.length || !track} onClick={start}>{segments.length === 1 ? t('1 Abschnitt exportieren …', 'Export 1 segment …') : t(`${segments.length} Abschnitte exportieren …`, `Export ${segments.length} segments …`)}</button>}
        {!segments.length && <p className="muted">{t('Es ist noch kein Abschnitt ausgewählt.', 'No segment has been selected yet.')}</p>}
        {exported && <>
            <Info kind="good">{t('Fertig! In Incyclist den Ordner importieren.', 'Done! Import the folder in Incyclist.')}</Info>
            {exported.map(e => <div className="card" key={e.xml}><strong>{e.title}</strong><small>{km(e.distance)} · {num(e.ascent)} {t('hm', 'm up')} · {duration(e.duration)}</small>
                <button onClick={() => window.studio.reveal(e.xml)}>{t('Im Ordner zeigen', 'Show in folder')}</button></div>)}
        </>}
    </>
}

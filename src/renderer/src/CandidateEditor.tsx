import { useState } from 'react'
import { totalLength } from '../../core/intervals'
import { locate } from '../../core/job'
import type { Problem } from '../../core/problems'
import { newId } from '../../core/suggest'
import type { Candidate, Correction, Cut, ElevationSource, ExportSettings, Interval, RoutePart } from '../../core/types'
import { clock, duration, km, num, t } from './i18n'
import {
    addCorrection, closeCandidate, countryAt, currentSample, edit, endGroup, fixProblems, loadTerrain, markClimbHere, removeItem, runExport, seek, setEdge, setMarker, setStep, showRange, splitCandidate, type Step,
    suggestNewCuts, toggleCut, updateCandidate, useStudio
} from './store'
import { Info, type Plan, Slider, TimeInput, usePlan, useThumbnail } from './widgets'

type Props = { candidate: Candidate, plan: Plan }
const overlaps = (a: Interval, b: Interval) => a.t0 < b.t1 && a.t1 > b.t0

const RangeStep = ({ candidate: c, plan }: Props) => {
    const { time, track } = useStudio()
    const edge = (key: 't0' | 't1', label: string) => <div className="card">
        <strong>{label}</strong>
        <div className="row"><TimeInput label={label} value={c[key]} onChange={v => { setEdge(c.id, key, v); seek(v, true) }} />
            {[-10, -1, 1, 10].map(d => <button key={d} onClick={() => { setEdge(c.id, key, c[key] + d, `edge-${key}`); seek(c[key] + d, true) }}>{d > 0 ? '+' : '−'}{Math.abs(d)} s</button>)}</div>
        <div className="row"><button className="primary" onClick={() => setEdge(c.id, key, time)}>{t('Aktuelles Bild übernehmen', 'Use current picture')}</button>
            <button onClick={() => { seek(c[key], true); showRange({ t0: c[key], t1: c[key] }, 60) }}>{t('Zeigen', 'Show')}</button></div>
        <small>{clock(c[key])} · {km(currentSample(track, c[key])!.dist)}</small>
    </div>
    return <>
        <p className="muted">{t('Die Ränder lassen sich auch in der Zeitleiste ziehen (grüner Balken).', 'The edges can be dragged in the timeline as well (green bar).')}</p>
        {edge('t0', t('Start', 'Start'))}
        {edge('t1', t('Ende', 'End'))}
        {!plan.kept.length && <Info kind="warn">{t('In diesem Bereich gibt es kein Video.', 'There is no video in this range.')}</Info>}
        <button disabled={time < c.t0 + 10 || time > c.t1 - 10} onClick={() => splitCandidate(c.id)}>{t('Beim aktuellen Bild in zwei Kandidaten teilen', 'Split into two candidates at the current picture')}</button>
    </>
}

const MarkerSelect = ({ id, distance }: { id: string, distance: number }) => {
    const { project: { markers } } = useStudio(), value = markers[id]
    return <label className="marker" title={t('Schreibt einen <cut> in die XML, damit Incyclist den Positionswechsel kennt', 'Writes a <cut> to the XML, so that Incyclist knows about the change of position')}>Cut-Marker
        <select value={value === undefined ? 'auto' : value ? 'yes' : 'no'} onChange={e => setMarker(id, e.target.value === 'auto' ? undefined : e.target.value === 'yes')}>
            <option value="auto">{distance >= 3 ? t('automatisch: ja', 'automatic: yes') : t('automatisch: nein', 'automatic: no')}</option><option value="yes">{t('ja', 'yes')}</option><option value="no">{t('nein', 'no')}</option></select></label>
}

const StopsStep = ({ candidate: c, plan }: Props) => {
    const { track, placements, project: { cuts, stops }, selectedId } = useStudio()
    const [all, setAll] = useState(false), [video, setVideo] = useState(''), [state, setState] = useState('')
    const [from, setFrom] = useState<number>(), [to, setTo] = useState<number>(), [min, setMin] = useState(0)
    const set = (change: Partial<typeof stops>) => edit({ stops: { ...stops, ...change } }, 'stops')
    const scope: Interval = all ? { t0: track!.t0, t1: track!.t1 } : c
    const videoOf = (i: Interval) => placements.findIndex(p => overlaps(i, p))
    const shown = cuts.filter(cut => overlaps(cut, scope) && (!video || placements[videoOf(cut)]?.rec.id === video) && (!state || cut.enabled === (state === 'cut'))
        && cut.t1 >= (from ?? -Infinity) && cut.t0 <= (to ?? Infinity) && cut.t1 - cut.t0 >= min)
    const off = plan.joins.filter(j => j.kind === 'off')
    const removed = cuts.filter(cut => cut.enabled && overlaps(cut, c))
    const show = (i: Interval, id?: string) => { useStudio.setState({ selectedId: id, playing: false }); seek(i.t0 - 2); showRange(i, 60) }
    const many = (enabled: boolean) => edit({ cuts: cuts.map(x => shown.includes(x) ? { ...x, enabled } : x) })
    const row = (cut: Cut) => {
        const join = plan.joins.find(j => j.key === cut.id), n = videoOf(cut)
        return <div className={`item stop ${cut.id === selectedId ? 'selected' : ''}`} key={cut.id}>
            <button className={`toggle ${cut.enabled ? 'on' : ''}`} aria-pressed={cut.enabled} onClick={() => toggleCut(cut.id)}>{cut.enabled ? `✂ ${t('entfernt', 'removed')}` : t('bleibt', 'kept')}</button>
            <button className="link" onClick={() => show(cut, cut.id)}>{cut.source === 'stop' ? t('Stopp', 'Stop') : t('Schnitt', 'Cut')} {km(currentSample(track, cut.t0)!.dist)}<small>{n >= 0 && `#${n + 1} · `}{duration(cut.t0 - track!.t0)} · {t('Dauer', 'length')} {duration(cut.t1 - cut.t0)}</small></button>
            {cut.source === 'manual' && <button className="close" title={t('Löschen', 'Delete')} onClick={() => removeItem(cut.id)}>×</button>}
            {cut.id === selectedId && join && <MarkerSelect id={cut.id} distance={join.distance} />}
        </div>
    }
    return <>
        <p><strong>{removed.length}</strong> {t('Stopps/Schnitte entfernen', 'stops/cuts remove')} <strong>{duration(totalLength(removed))}</strong>. <span className="muted">{t('Anklicken geht auch in der Zeitleiste (Zeile „Stopps“), auf der Karte und im Bild.', 'You can click them in the timeline (row “Stops”), on the map and in the picture as well.')}</span></p>
        <details open={all || !!video || !!state || from !== undefined || to !== undefined || min > 0}><summary>{t('Filter', 'Filter')} ({shown.length}/{cuts.length})</summary>
            <label className="field">{t('Bereich', 'Range')}<select value={all ? 'all' : ''} onChange={e => setAll(!!e.target.value)}><option value="">{t('Dieser Kandidat', 'This candidate')}</option><option value="all">{t('Ganze Fahrt', 'Whole ride')}</option></select></label>
            <label className="field">Video<select value={video} onChange={e => setVideo(e.target.value)}><option value="">{t('Alle', 'All')}</option>{placements.map((p, i) => <option key={p.rec.id} value={p.rec.id}>#{i + 1} {p.rec.name}</option>)}</select></label>
            <div className="field">{t('Zeit', 'Time')}<span className="row"><TimeInput label={t('von', 'from')} value={from ?? scope.t0} onChange={setFrom} />–<TimeInput label={t('bis', 'to')} value={to ?? scope.t1} onChange={setTo} /></span></div>
            <label className="field">{t('Mindestdauer', 'Min. length')}<span className="row"><input type="number" min={0} value={min} aria-label={t('Mindestdauer', 'Min. length')} onChange={e => setMin(Number(e.target.value))} /> s</span></label>
            <label className="field">{t('Zustand', 'State')}<select value={state} onChange={e => setState(e.target.value)}><option value="">{t('Alle', 'All')}</option><option value="cut">{t('entfernt', 'removed')}</option><option value="keep">{t('bleibt', 'kept')}</option></select></label>
            <button onClick={() => { setAll(false); setVideo(''); setState(''); setFrom(undefined); setTo(undefined); setMin(0) }}>{t('Filter zurücksetzen', 'Reset filter')}</button>
        </details>
        <div className="list">{shown.map(row)}</div>
        {shown.length > 1 && <div className="row gap"><button onClick={() => many(true)}>{t('Alle gezeigten entfernen', 'Remove all shown')}</button><button onClick={() => many(false)}>{t('Alle behalten', 'Keep all')}</button></div>}
        {!shown.length && <p className="muted">{t('Keine Stopps.', 'No stops.')}</p>}
        {off.length > 0 && <><h3>{t('Kamera war aus', 'Camera was off')}</h3>
            {off.map(j => <div className="item stop" key={j.key}><button className="link" onClick={() => show(j)}>{t('Sprung um', 'Jump of')} {num(j.distance)} m<small>{duration(j.t0 - track!.t0)} · {t('Pause', 'break')} {duration(j.t1 - j.t0)}</small></button><MarkerSelect id={j.key} distance={j.distance} /></div>)}</>}
        <h3>{t('Eigener Schnitt', 'Your own cut')}</h3>
        <p className="muted">{t('Bereich in der Zeitleiste aufziehen und „Herausschneiden“ wählen.', 'Drag a range in the timeline and choose “Cut out”.')}</p>
        <details><summary>{t('Stopps neu suchen', 'Search stops again')}</summary>
            <Slider label={t('Stillstand unter', 'Standing below')} value={stops.stopSpeed} min={1} max={8} step={0.5} unit="km/h" onChange={stopSpeed => set({ stopSpeed, slowSpeed: Math.max(stops.slowSpeed, stopSpeed) })} />
            <Slider label={t('Schnitt erweitern bis', 'Extend the cut up to')} value={stops.slowSpeed} min={3} max={20} step={0.5} unit="km/h" onChange={slowSpeed => set({ slowSpeed: Math.max(slowSpeed, stops.stopSpeed) })} />
            <Slider label={t('Mindestdauer', 'Minimum duration')} value={stops.minDuration} min={1} max={30} unit="s" onChange={minDuration => set({ minDuration })} />
            <button onClick={suggestNewCuts}>{t('Suchen (deine Änderungen bleiben)', 'Search (keeps your changes)')}</button>
        </details>
    </>
}

const problemText = (p: Problem) => ({
    gradient: `${t('Steigungsspitze', 'Gradient spike')} ${num(p.value)} %`,
    speed: `${t('Geschwindigkeitssprung', 'Jump in speed')} (${num(p.value)} km/h)`,
    slow: `${t('Zu langsam für Incyclist', 'Too slow for Incyclist')} (${num(p.value, 1)} km/h)`,
    gps: `${t('GPS-Lücke', 'GPS gap')} ${num(p.value)} s`,
    jump: `${t('Positionswechsel ohne Cut-Marker', 'Change of position without cut marker')} (${num(p.value)} m)`
}[p.kind])

const Problems = ({ plan }: { plan: Plan }) => {
    const { track } = useStudio(), { problems } = plan
    if (!problems.length) return <Info kind="good">{t('Keine Auffälligkeiten gefunden.', 'Nothing suspicious found.')}</Info>
    const fixable = problems.filter(p => p.fix)
    return <>
        <h3>{t('Automatisch gefunden', 'Found automatically')} ({problems.length})</h3>
        <div className="list">{problems.map(p => <div className="item" key={p.id}>
            <button className="link" onClick={() => { seek((p.t0 + p.t1) / 2); showRange(p, 40) }}>{problemText(p)}<small>{duration(p.t0 - track!.t0)} · {km(currentSample(track, p.t0)!.dist)}</small></button>
            {p.fix && <button onClick={() => fixProblems([p])}>{p.kind === 'slow' ? t('Herausschneiden', 'Cut out') : t('Beheben', 'Fix')}</button>}</div>)}</div>
        {fixable.length > 1 && <button className="gap" onClick={() => fixProblems(fixable)}>{t('Alle beheben', 'Fix all')} ({fixable.length})</button>}
    </>
}

const TrackStep = ({ candidate: c, plan }: Props) => {
    const { track, project, tool, terrain, selection } = useStudio()
    const [max, setMax] = useState(10), [delta, setDelta] = useState(5)
    const { stats } = track!, s = project.track
    const set = (change: Partial<typeof s>, group?: string) => edit({ track: { ...s, ...change } }, group)
    const source = async (eleSource: ElevationSource) => {
        if (eleSource !== 'recorded' && !terrain && !await loadTerrain()) return
        set({ eleSource })
    }
    const names: Record<Correction['kind'], string> = {
        move: t('Position verschoben', 'Position moved'), straight: t('GPS begradigt', 'GPS straightened'), 'speed-linear': t('Geschwindigkeit linear', 'Linear speed'),
        'climb-start': t('Steigung beginnt', 'Climb starts'), 'climb-end': t('Steigung endet', 'Climb ends'),
        'ele-linear': t('Steigung konstant', 'Constant gradient'), 'ele-shift': t('Höhe geändert', 'Elevation changed'), 'ele-smooth': t('Profil geglättet', 'Profile smoothed'), 'ele-limit': t('Steigung begrenzt', 'Gradient limited')
    }
    const time = (x: Correction) => 't' in x ? x.t : x.t0
    const corrections = project.corrections.filter(x => time(x) >= c.t0 - 60 && time(x) <= c.t1 + 60)
    const tool_ = (label: string, hint: string, apply: (r: Interval) => void) => <button disabled={!selection} title={hint} onClick={() => apply(selection!)}>{label}</button>
    return <>
        <Problems plan={plan} />
        <h3>{t('Steigung an das Bild anpassen', 'Match a climb with the picture')}</h3>
        <p className="muted">{t('Im Video zum Anfang oder Ende einer Steigung gehen und markieren. Das Profil wird so verschoben, dass die Steigung genau zwischen den Punkten liegt.', 'Go to the start or end of a climb in the video and mark it. The profile is moved so that the climb lies exactly between the points.')}</p>
        <div className="row wrap"><button onClick={() => markClimbHere('start')}>◢ {t('Steigung beginnt hier', 'Climb starts here')}</button><button onClick={() => markClimbHere('end')}>{t('Steigung endet hier', 'Climb ends here')} ◣</button></div>

        <h3>{t('Bereich korrigieren', 'Correct a range')}</h3>
        {selection ? <p>{duration(selection.t1 - selection.t0)} · {km(currentSample(track, selection.t1)!.dist - currentSample(track, selection.t0)!.dist)}</p> : <Info>{t('Bereich in der Zeitleiste aufziehen (oder I / O drücken).', 'Drag a range in the timeline (or press I / O).')}</Info>}
        <div className="tools">
            <small>{t('Geschwindigkeit', 'Speed')}</small>
            {tool_(t('Linear von Start bis Ende', 'Linear from start to end'), t('Verschiebt die Punkte entlang der Strecke, bis sich die Geschwindigkeit gleichmäßig ändert', 'Moves the points along the road until the speed changes evenly'), r => addCorrection({ kind: 'speed-linear', ...r }))}
            <small>{t('Höhenprofil', 'Elevation profile')}</small>
            {tool_(t('Glätten', 'Smooth'), t('Mehrmals anwenden für mehr Wirkung', 'Apply several times for more effect'), r => addCorrection({ kind: 'ele-smooth', ...r, length: 200 }))}
            {tool_(t('Konstante Steigung', 'Constant gradient'), t('z.B. für Tunnel und Brücken', 'e.g. for tunnels and bridges'), r => addCorrection({ kind: 'ele-linear', ...r }))}
            <span className="row">{tool_(t('Steigung begrenzen auf', 'Limit gradient to'), t('Entfernt Spitzen, Start- und Endhöhe bleiben', 'Removes spikes, keeps the height at start and end'), r => addCorrection({ kind: 'ele-limit', ...r, max }))}<input type="number" min={0} max={40} value={max} aria-label="%" onChange={e => setMax(Number(e.target.value))} /> %</span>
            <span className="row">{tool_(t('Mitte anheben um', 'Raise the middle by'), t('Negativ: absenken', 'Negative: lower'), r => addCorrection({ kind: 'ele-shift', ...r, delta }))}<input type="number" value={delta} aria-label={t('Meter', 'metres')} onChange={e => setDelta(Number(e.target.value))} /> m</span>
            <small>{t('Position', 'Position')}</small>
            {tool_(t('GPS begradigen', 'Straighten GPS'), t('Ersetzt die Positionen durch eine gerade Linie', 'Replaces the positions by a straight line'), r => addCorrection({ kind: 'straight', ...r }))}
            <button className={tool === 'move' ? 'active' : ''} onClick={() => useStudio.setState({ tool: tool === 'move' ? 'select' : 'move', playing: false })}>{t('Punkt auf der Karte verschieben', 'Move a point on the map')}</button>
        </div>
        {corrections.length > 0 && <><h3>{t('Korrekturen', 'Corrections')} ({corrections.length})</h3>
            {corrections.map(x => <div className="item" key={x.id}><button className="link" onClick={() => { seek(time(x)); showRange('t' in x ? { t0: x.t, t1: x.t } : x, 60) }}>{names[x.kind]}<small>{duration(time(x) - track!.t0)}{x.kind === 'ele-shift' && ` · ${num(x.delta)} m`}{x.kind === 'ele-limit' && ` · ${num(x.max)} %`}</small></button><button className="close" title={t('Entfernen', 'Remove')} onClick={() => removeItem(x.id)}>×</button></div>)}</>}

        <details><summary>{t('Glättung der ganzen Fahrt', 'Smoothing of the whole ride')}</summary>
            <table><thead><tr><th /><th>{t('Aufzeichnung', 'Recording')}</th><th>{t('Bereinigt', 'Cleaned')}</th></tr></thead><tbody>
                <tr><td>{t('Distanz', 'Distance')}</td><td>{km(stats.rawDistance)}</td><td>{km(stats.distance)}</td></tr>
                <tr><td>{t('Anstieg', 'Ascent')}</td><td>{num(stats.rawAscent)} m</td><td>{num(stats.ascent)} m</td></tr>
                <tr><td>{t('GPS-Ausreißer', 'GPS outliers')}</td><td>{stats.outliers}</td><td>0</td></tr>
            </tbody></table>
            <Slider label={t('GPS-Glättung', 'GPS smoothing')} value={s.gpsNoise} min={1} max={15} unit="m" onChange={gpsNoise => set({ gpsNoise }, 'gps')} />
            <Slider label={t('Höhen-Glättung', 'Elevation smoothing')} value={s.eleSmoothing} min={20} max={400} step={10} unit="m" onChange={eleSmoothing => set({ eleSmoothing }, 'ele')} />
            {([['recorded', t('Höhe aus der Aufzeichnung', 'Elevation of the recording')], ['combined', t('Aufzeichnung + Geländemodell', 'Recording + terrain model')], ['terrain', t('Nur Geländemodell', 'Terrain model only')]] as const).map(([id, label]) =>
                <label key={id} className="radio"><input type="radio" name="ele" disabled={id === 'combined' && !stats.hasElevation} checked={s.eleSource === id} onChange={() => source(id)} />{label}</label>)}
            <p className="muted">{t('Für das Geländemodell werden Höhenkacheln der Umgebung aus dem Internet geladen (AWS Terrain Tiles).', 'The terrain model loads elevation tiles of the area from the internet (AWS Terrain Tiles).')}</p>
        </details>
    </>
}

const MetaStep = ({ candidate: c }: Props) => {
    const { project: { candidates }, time, placements, selection } = useStudio()
    const picture = useThumbnail(c), update = (change: Partial<Candidate>, group?: string) => updateCandidate(c.id, change, group && `${group}-${c.id}`)
    const inside = time >= c.t0 && time <= c.t1 && !!locate(placements, time)
    const detected = countryAt(c.t0)
    const part = (id: string, change: Partial<RoutePart>, group?: string) => update({ parts: c.parts.map(p => p.id === id ? { ...p, ...change } : p) }, group)
    const image = async () => { const f = await window.studio.chooseImage(); if (f) update({ previewImage: f }) }
    return <>
        <label className="field">{t('Titel', 'Title')}<input value={c.name} onChange={e => update({ name: e.target.value }, 'name')} onBlur={endGroup} /></label>
        <label className="field">{t('Land', 'Country')}<span className="row"><input className="country" value={c.country} maxLength={2} placeholder="DE" onChange={e => update({ country: e.target.value.toUpperCase() }, 'country')} onBlur={endGroup} />
            {c.country === detected ? <small>{t('automatisch erkannt', 'detected automatically')}</small> : detected && <button onClick={() => update({ country: detected })}>{t('Erkannt', 'Detected')}: {detected}</button>}</span></label>
        <label className="field column">{t('Beschreibung', 'Description')}<textarea rows={2} value={c.description} onChange={e => update({ description: e.target.value }, 'description')} onBlur={endGroup} /></label>
        <label className="field">Next-Video<select value={c.next ?? ''} onChange={e => update({ next: e.target.value || undefined })}><option value="">{t('– keins –', '– none –')}</option>{candidates.filter(o => o.id !== c.id).map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>

        <h3>{t('Vorschaubild', 'Preview image')} (384×216)</h3>
        {picture ? <img className="preview" src={picture} alt={t('Vorschaubild', 'Preview image')} /> : <div className="noimage">{t('Kein Vorschaubild', 'No preview image')}</div>}
        <div className="row wrap gap"><button disabled={!inside} onClick={() => update({ previewT: time, previewImage: undefined })}>{t('Aktuelles Bild', 'Current picture')}</button><button onClick={image}>{t('Bild importieren …', 'Import image …')}</button>
            {c.previewImage ? <button onClick={() => update({ previewImage: undefined })}>{t('Wieder aus dem Film', 'From the film again')}</button> : <button onClick={() => seek(c.previewT, true)}>{t('Im Film zeigen', 'Show in film')}</button>}</div>

        <h3>{t('Segmente (optional)', 'Segments (optional)')}</h3>
        <p className="muted">{t('Teile der Strecke, die man in Incyclist einzeln auswählen kann, z.B. ein Anstieg.', 'Parts of the route that can be selected in Incyclist, e.g. a climb.')}</p>
        {c.parts.map(p => <div className="card" key={p.id}><input value={p.name} aria-label={t('Name', 'Name')} onChange={e => part(p.id, { name: e.target.value }, 'part')} onBlur={endGroup} /><button className="close" title={t('Entfernen', 'Remove')} onClick={() => update({ parts: c.parts.filter(o => o.id !== p.id) })}>×</button>
            <div className="row"><TimeInput label={t('Start', 'Start')} value={p.t0} onChange={v => part(p.id, { t0: Math.max(c.t0, Math.min(v, p.t1 - 5)) })} />–<TimeInput label={t('Ende', 'End')} value={p.t1} onChange={v => part(p.id, { t1: Math.min(c.t1, Math.max(v, p.t0 + 5)) })} /><button onClick={() => { showRange(p); seek(p.t0) }}>{t('Zeigen', 'Show')}</button></div></div>)}
        <button disabled={!selection} title={t('Bereich in der Zeitleiste aufziehen', 'Drag a range in the timeline')} onClick={() => { update({ parts: [...c.parts, { id: newId(), name: `${t('Segment', 'Segment')} ${c.parts.length + 1}`, t0: Math.max(c.t0, selection!.t0), t1: Math.min(c.t1, selection!.t1) }].filter(p => p.t1 > p.t0) }); useStudio.setState({ selection: undefined }) }}>{selection ? t('Auswahl als Segment', 'Selection as segment') : t('Segment: zuerst Bereich in der Zeitleiste aufziehen', 'Segment: drag a range in the timeline first')}</button>
    </>
}

export const ExportSettingsForm = () => {
    const { project: { exportSettings: s }, placements, exportProgress } = useStudio()
    const set = (change: Partial<ExportSettings>) => edit({ exportSettings: { ...s, ...change } })
    const source = placements[0]?.rec.chapters[0]
    const wide = source && Math.abs(source.width / source.height - 16 / 9) > 0.02
    return <fieldset disabled={!!exportProgress}>
        <label className="field">{t('Auflösung', 'Resolution')}<select value={s.height} onChange={e => set({ height: Number(e.target.value) as ExportSettings['height'] })}>
            {[720, 1080, 1440, 2160].map(h => <option key={h} value={h}>{h === 2160 ? '4K (2160p)' : `${h}p`}</option>)}</select></label>
        <label className="field">{t('Qualität', 'Quality')}<select value={s.quality} onChange={e => set({ quality: e.target.value as ExportSettings['quality'] })}>
            <option value="small">{t('Kleine Datei', 'Small file')}</option><option value="normal">Normal</option><option value="high">{t('Hoch', 'High')}</option></select></label>
        <label className="field">{t('Berechnung', 'Encoding')}<select value={s.encoder} onChange={e => set({ encoder: e.target.value as ExportSettings['encoder'] })}>
            <option value="software">{t('Software (beste Qualität)', 'Software (best quality)')}</option><option value="hardware">{t('Grafikkarte (schneller)', 'Graphics card (faster)')}</option></select></label>
        {wide && <label className="radio"><input type="checkbox" checked={s.cropTo16x9} onChange={e => set({ cropTo16x9: e.target.checked })} />{t('Auf 16:9 zuschneiden', 'Crop to 16:9')}</label>}
    </fieldset>
}

/** `only`: one candidate, otherwise all that are enabled */
export const exportButtons = (only?: string) => {
    const { project: { candidates }, exportProgress: p, exported } = useStudio.getState()
    const n = candidates.filter(c => c.enabled).length, done = Object.values(exported).filter(e => !only || e.id === only)
    return <>
        {p
            ? <><progress value={(p.item + p.progress) / p.total} /><p>{t('Video', 'Video')} {p.item + 1}/{p.total} · {p.step === 'video' ? `${num(p.progress * 100)} %` : t('wird fertiggestellt', 'finishing')}</p>
                <button onClick={() => window.studio.cancelExport()}>{t('Abbrechen', 'Cancel')}</button></>
            : <button className="primary" disabled={!only && !n} onClick={() => runExport(only)}>{only ? t('Diesen Kandidaten exportieren …', 'Export this candidate …') : n === 1 ? t('1 Kandidat exportieren …', 'Export 1 candidate …') : t(`${n} Kandidaten exportieren …`, `Export ${n} candidates …`)}</button>}
        {!p && done.length > 0 && <><Info kind="good">{t('Fertig! In Incyclist den Ordner importieren.', 'Done! Import the folder in Incyclist.')}</Info>
            {done.map(e => <div className="card" key={e.xml}><strong>{e.title}</strong><small>{km(e.distance)} · {num(e.ascent)} {t('hm', 'm up')} · {duration(e.duration)}</small>
                <button onClick={() => window.studio.reveal(e.xml)}>{t('Im Ordner zeigen', 'Show in folder')}</button></div>)}</>}
    </>
}

const TestStep = ({ candidate: c, plan }: Props) => {
    const { playing, speed, project: { candidates } } = useStudio()
    const { route, problems } = plan
    return <>
        <p className="muted">{t('So läuft das fertige Video in Incyclist: links das Bild, darunter Profil, Steigung und Geschwindigkeit. Ein Klick in das Profil springt dorthin.', 'This is how the finished video runs in Incyclist: the picture on the left, below it profile, gradient and speed. Click the profile to go there.')}</p>
        <div className="row"><button className="primary" disabled={!route} onClick={() => { if (!playing) seek(c.t0); useStudio.setState({ playing: !playing }) }}>{playing ? t('Anhalten', 'Stop') : t('Von Anfang an abspielen', 'Play from the start')}</button>
            {[1, 2, 4, 8].map(v => <button key={v} className={speed === v ? 'active' : ''} onClick={() => useStudio.setState({ speed: v })}>{v}×</button>)}</div>
        {route ? <table className="gap"><tbody>
            <tr><td>{t('Distanz', 'Distance')}</td><td>{km(route.distance)}</td></tr><tr><td>{t('Dauer', 'Duration')}</td><td>{duration(route.duration)}</td></tr><tr><td>{t('Anstieg', 'Ascent')}</td><td>{num(route.ascent)} m</td></tr>
            <tr><td>Cut-Marker</td><td>{route.points.filter(p => p.cut).length}</td></tr><tr><td>Next-Video</td><td>{candidates.find(o => o.id === c.next)?.name ?? '–'}</td></tr>
        </tbody></table> : <Info kind="warn">{t('Zu wenig Video in diesem Bereich.', 'Not enough video in this range.')}</Info>}
        {problems.length > 0 && <Info kind="warn">{problems.length} {t('offene Auffälligkeiten', 'open findings')} <button className="link inline" onClick={() => setStep('track')}>{t('ansehen', 'show')}</button></Info>}
        <h2>Export</h2>
        <ExportSettingsForm />
        {route && exportButtons(c.id)}
    </>
}

const STEPS: Record<Step, (p: Props) => React.ReactNode> = { range: RangeStep, stops: StopsStep, track: TrackStep, meta: MetaStep, test: TestStep }

export const CandidateEditor = ({ candidate }: { candidate: Candidate }) => {
    const { step } = useStudio(), plan = usePlan(candidate)
    if (!plan) return null
    const steps: [Step, string][] = [['range', t('Start/Ende', 'Start/end')], ['stops', t('Stopps', 'Stops')], ['track', t('Strecke', 'Track')], ['meta', t('Angaben', 'Details')], ['test', t('Test & Export', 'Test & export')]]
    const index = steps.findIndex(([id]) => id === step), following = steps[index + 1], Content = STEPS[step]
    return <>
        <div className="row head"><button onClick={closeCandidate} title={t('Alle Kandidaten', 'All candidates')}>←</button><h2>{candidate.name}</h2></div>
        <div className="choice" role="tablist">{steps.map(([id, label]) => <button key={id} role="tab" aria-selected={id === step} className={id === step ? 'active' : ''} onClick={() => setStep(id)}>{label}{id === 'track' && plan.problems.length > 0 && <b className="count">{plan.problems.length}</b>}</button>)}</div>
        <Content key={step} candidate={candidate} plan={plan} />
        {following && <button className="primary next" onClick={() => setStep(following[0])}>{t('Weiter', 'Next')}: {following[1]} →</button>}
    </>
}

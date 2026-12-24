import { useState } from 'react'
import { locate } from '../../core/job'
import { GOOD_MATCH, outsideRide } from '../../core/sync'
import { gradientAt } from '../../core/track'
import type { Candidate, Interval } from '../../core/types'
import { CandidateEditor, exportButtons } from './CandidateEditor'
import { ExportSettingsForm } from './ExportSettings'
import { clock, duration, km, num, t } from './i18n'
import {
    addCandidate, addFiles, chainAll, currentSample, fullRange, openCandidate, openTab, removeItem, removeRecording, removeReference, seek, shiftVideos, showRange, suggestAgain, synchronise, updateCandidate, useCertainMatch, useStudio
} from './store'
import { Info, TimeInput, usePlan, useThumbnail } from './widgets'

const sum = (list: number[]) => list.reduce((s, v) => s + v, 0)

export const FilesPanel = () => {
    const { recordings, media, track, rideName, analysing } = useStudio(), certain = useCertainMatch()
    const videos = async () => addFiles(await window.studio.chooseVideos())
    const folder = async () => addFiles(await window.studio.chooseVideoFolder())
    const gpx = async () => { const f = await window.studio.chooseGpx(); if (f) await addFiles([f]) }
    const ready = track && recordings.length > 0
    return <>
        <h2>{t('GPS-Aufzeichnung', 'GPS recording')}</h2>
        {track
            ? <div className="card"><strong>{rideName}</strong><small>{km(track.stats.distance)} · {clock(track.t0)} – {clock(track.t1)}</small></div>
            : <p className="muted">{t('Die aufgezeichnete Fahrt, als GPX aus Garmin Connect exportiert.', 'The recorded ride, exported as GPX from Garmin Connect.')}</p>}
        <button className={track ? '' : 'primary'} onClick={gpx}>{track ? t('Andere GPX-Datei …', 'Other GPX file …') : t('GPX-Datei wählen …', 'Choose GPX file …')}</button>

        <h2>{t('Aufnahmen', 'Recordings')}</h2>
        {recordings.map((r, i) => {
            const progress = sum(r.chapters.map(c => media[c.path]?.progress ?? 0)) / r.chapters.length
            const c = r.chapters[0]
            return <div className="card" key={r.id}>
                <strong>#{i + 1} {r.name}</strong><button className="close" title={t('Entfernen', 'Remove')} onClick={() => removeRecording(r.id)}>×</button>
                <small>{duration(r.duration)} · {c.width}×{c.height} · {num(c.fps)} fps{r.chapters.length > 1 && ` · ${r.chapters.length} ${t('Dateien', 'files')}`}</small>
                <small>{r.gpsStart !== undefined ? t('GPS der Kamera gefunden', 'Camera GPS found') : t('ohne GPS', 'no GPS')}{r.motion?.source === 'accelerometer' && ` · ${t('Bewegungssensor', 'motion sensor')}`}{c.lrv && ' · LRV'}</small>
                {progress < 1 && <progress value={progress} title={t('Vorschau wird erstellt', 'Creating the preview')} />}
            </div>
        })}
        {!recordings.length && <p className="muted">{t('Am einfachsten den Ordner der Kamera wählen (z.B. DCIM/100GOPRO). Geteilte Aufnahmen (GH01…, GH02…) werden zusammengesetzt, LRV-Dateien als schnelle Vorschau benutzt.', 'The easiest way is to choose the folder of the camera (e.g. DCIM/100GOPRO). Split recordings (GH01…, GH02…) are joined, LRV files are used as fast preview.')}</p>}
        <div className="row wrap">
            <button className={recordings.length ? '' : 'primary'} onClick={folder}>{t('Ordner wählen …', 'Choose folder …')}</button>
            <button onClick={videos}>{t('Einzelne Dateien …', 'Single files …')}</button>
        </div>
        {!ready && <p className="muted gap">{t('Dateien und Ordner können auch in das Fenster gezogen werden.', 'You can also drop files and folders onto the window.')}</p>}
        {ready && certain && <Info kind="good"><strong>{t('Über das GPS der Kamera abgeglichen', 'Matched by the camera GPS')}</strong><br />{t('Ein Referenzpunkt ist nicht nötig.', 'No reference point is needed.')}</Info>}
        {ready && (certain
            ? <button className="primary next" onClick={() => openTab('candidates')}>{t('Weiter: Videos', 'Next: videos')} →</button>
            : <button className="primary next" onClick={() => openTab('sync')}>{t('Weiter: Referenzpunkt', 'Next: reference point')} →</button>)}
        {analysing > 0 && <p className="muted gap">{t('Die Vorschau wird im Hintergrund erstellt, du kannst schon weitermachen.', 'The preview is created in the background, you can go on already.')}</p>}
    </>
}

export const SyncPanel = () => {
    const { recordings, project: { sync, cuts }, syncInfo, track, time, media, tool, placements, analysing } = useStudio()
    if (!track || !recordings.length) return <Info>{t('Zuerst GPX und Aufnahmen einlesen.', 'Load GPX and recordings first.')}</Info>
    const outside = outsideRide(placements, track)
    const here = locate(placements, time), matching = tool === 'match'
    const chapters = recordings.flatMap(r => r.chapters)
    const progress = (sum(chapters.map(c => media[c.path]?.progress ?? 0)) + sum(recordings.map(r => r.motion ? 1 : 0))) / (chapters.length + recordings.length)
    const stops = cuts.filter(c => c.source === 'stop' && locate(placements, (c.t0 + c.t1) / 2)).slice(0, 8)
    const moved = syncInfo?.moved ?? 0
    const good = syncInfo && syncInfo.confidence >= GOOD_MATCH
    return <>
        <h2>{t('Welches Bild gehört zu welcher Stelle?', 'Which picture belongs to which place?')}</h2>
        {analysing > 0
            ? <Info>{t('Automatischer Abgleich: Die Bewegung in den Aufnahmen wird noch gemessen. Das Ergebnis kommt von selbst.', 'Automatic matching: the motion in the recordings is still being measured. The result will appear by itself.')}<progress value={progress} /></Info>
            : syncInfo && <Info kind={good ? 'good' : 'warn'}><strong>{{
                reference: t('Referenzpunkt gesetzt', 'Reference point set'),
                gps: t('Automatisch über das GPS der Kamera abgeglichen', 'Matched automatically by the GPS of the camera'),
                motion: t('Automatisch über Stopps und Bewegung abgeglichen', 'Matched automatically by stops and motion'),
                clock: t('Nur nach der Uhr der Kamera abgeglichen', 'Matched by the camera clock only'),
                none: t('Automatisch war keine Zuordnung möglich', 'Could not be matched automatically')
            }[syncInfo.method]}</strong><br />{Math.abs(moved) < 0.05 ? t('Die Lage hat sich dabei nicht geändert.', 'This did not change the position.') : t(`Aufnahmen um ${num(Math.abs(moved), 1)} s verschoben.`, `Recordings shifted by ${num(Math.abs(moved), 1)} s.`)} {!good && t('Bitte einen Referenzpunkt setzen.', 'Please set a reference point.')}</Info>}
        {outside.length > 0 && <Info kind="warn">{t('Liegt außerhalb der GPS-Aufzeichnung', 'Is outside of the GPS recording')}: {outside.map(p => p.rec.name).join(', ')}</Info>}

        <h3>{t('Stimmt es? Hier muss das Rad im Bild stehen:', 'Is it right? The bike must be standing in the picture here:')}</h3>
        {stops.length
            ? <div className="row wrap">{stops.map((c, i) => <button key={c.id} onClick={() => { seek((c.t0 + c.t1) / 2, true); showRange(c, 60) }}>▶ {t('Stopp', 'Stop')} {i + 1}</button>)}</div>
            : <p className="muted">{t('Im gefilmten Teil gibt es keinen Stopp.', 'There is no stop in the filmed part.')}</p>}

        <h3>{t('Referenzpunkt setzen', 'Set a reference point')}</h3>
        <ol className="steps">
            <li className={matching ? 'done' : ''}>{t('In der Aufnahme zu einer Stelle gehen, die du genau wiedererkennst: Kreuzung, Brücke, Anhalten oder Losfahren.', 'Go to a place in the recording that you recognise exactly: a junction, a bridge, stopping or starting.')}</li>
            <li className={matching ? 'done' : ''}><button className={matching ? 'active' : 'primary'} disabled={!here} onClick={() => useStudio.setState({ tool: matching ? 'select' : 'match', playing: false })}>{matching ? t('Abbrechen', 'Cancel') : t('Dieses Bild zuordnen', 'Match this picture')}</button>
                {!here && <small>{t('Hier gibt es keine Aufnahme.', 'There is no recording here.')}</small>}</li>
            <li className={matching ? 'current' : ''}>{t('Die gleiche Stelle auf der Karte anklicken, oder unten in der Geschwindigkeitskurve (z.B. wo sie auf 0 fällt).', 'Click the same place on the map, or in the speed curve below (e.g. where it drops to 0).')}</li>
        </ol>
        {sync.references.map(ref => {
            const p = placements.find(p => p.rec.id === ref.recId)
            return p && <div className="item" key={ref.recId}><button className="link" onClick={() => seek(p.t0 + ref.at, true)}>📍 {p.rec.name}<small>{t('Aufnahme', 'Recording')} {duration(ref.at)} = {clock(ref.t)} · {km(currentSample(track, ref.t)!.dist)}</small></button>
                <button className="close" title={t('Entfernen', 'Remove')} onClick={() => removeReference(ref.recId)}>×</button></div>
        })}
        <p className="muted">{t('Ein Punkt genügt für alle Aufnahmen. Passt danach eine einzelne nicht, dort einen weiteren setzen.', 'One point is enough for all recordings. If a single one does not fit afterwards, set another one there.')}</p>

        <details><summary>{t('Fein verschieben', 'Fine adjustment')}</summary>
            <small>{t('Alle Aufnahmen (Sekunden)', 'All recordings (seconds)')}</small>
            <div className="row">{[-10, -1, -0.1, 0.1, 1, 10].map(d => <button key={d} onClick={() => shiftVideos(d)}>{d > 0 ? '+' : '−'}{num(Math.abs(d), Math.abs(d) < 1 ? 1 : 0)}</button>)}</div>
            {placements.length > 1 && placements.map(({ rec, t0 }) => <div key={rec.id}><small>{rec.name} · {clock(t0)}</small>
                <div className="row">{[-1, -0.1, 0.1, 1].map(d => <button key={d} onClick={() => shiftVideos(d, rec.id)}>{d > 0 ? '+' : '−'}{num(Math.abs(d), Math.abs(d) < 1 ? 1 : 0)}</button>)}<button onClick={() => seek(t0, true)}>{t('Zum Anfang', 'Go to start')}</button></div></div>)}
        </details>
        <button disabled={analysing > 0} onClick={synchronise}>{sync.references.length ? t('Referenzpunkte verwerfen, automatisch abgleichen', 'Discard reference points, match automatically') : t('Automatisch abgleichen', 'Match automatically')}</button>
        <button className="primary next" onClick={() => openTab('candidates')}>{t('Weiter: Videos', 'Next: videos')} →</button>
    </>
}

const HALF_HOUR = 1800

type Basis = 'time' | 'recording' | 'stops'

/** a new candidate from start and end time, from a recording, or from one stop to another */
const NewCandidate = () => {
    const { track, placements, selection, time, project: { cuts } } = useStudio()
    const [basis, setBasis] = useState<Basis>('recording')
    const [manual, setManual] = useState<Partial<Interval>>({})
    const [rec, setRec] = useState(''), [from, setFrom] = useState(''), [to, setTo] = useState('')
    const full = fullRange()
    const stops = cuts.filter(c => c.source === 'stop')
    const range = ((): Interval | undefined => {
        if (basis === 'time') return selection ?? { t0: manual.t0 ?? full.t0, t1: manual.t1 ?? full.t1 }
        if (basis === 'recording') { const p = placements.find(p => p.rec.id === rec) ?? placements[0]; return p && { t0: Math.max(p.t0, full.t0), t1: Math.min(p.t1, full.t1) } }
        return { t0: stops.find(c => c.id === from)?.t1 ?? full.t0, t1: stops.find(c => c.id === to)?.t0 ?? full.t1 }
    })()
    const set = (change: Partial<Interval>) => {
        const next = { t0: range!.t0, t1: range!.t1, ...change }
        useStudio.setState({ selection: undefined }); setManual(next)
    }
    const valid = range && range.t1 - range.t0 >= 10
    const stopLabel = (c: Interval) => `${km(currentSample(track, c.t0)!.dist)} · ${duration(c.t0 - full.t0)} (${duration(c.t1 - c.t0)})`
    return <div className="card form">
        <strong>{t('Neues Video aus …', 'New video from …')}</strong>
        <div className="choice">{([['recording', t('Aufnahme', 'Recording')], ['time', t('Start + Ende', 'Start + end')], ['stops', t('Stopps', 'Stops')]] as const).map(([id, label]) =>
            <button key={id} className={basis === id ? 'active' : ''} onClick={() => setBasis(id)}>{label}</button>)}</div>
        {basis === 'recording' && <select aria-label={t('Aufnahme', 'Recording')} value={rec || placements[0]?.rec.id} onChange={e => setRec(e.target.value)}>{placements.map((p, i) => <option key={p.rec.id} value={p.rec.id}>#{i + 1} {p.rec.name} · {duration(p.rec.duration)}</option>)}</select>}
        {basis === 'time' && range && <>
            <label className="field">{t('Start', 'Start')}<span className="row"><TimeInput label={t('Start', 'Start')} value={range.t0} onChange={t0 => set({ t0 })} /><button onClick={() => set({ t0: time })}>{t('Aktuelles Bild', 'Current picture')}</button></span></label>
            <label className="field">{t('Ende', 'End')}<span className="row"><TimeInput label={t('Ende', 'End')} value={range.t1} onChange={t1 => set({ t1 })} /><button onClick={() => set({ t1: time })}>{t('Aktuelles Bild', 'Current picture')}</button></span></label>
            <small>{t('Oder unten in der Zeitleiste einen Bereich aufziehen.', 'Or drag a range in the timeline below.')}</small>
        </>}
        {basis === 'stops' && <>
            <label className="field">{t('Von', 'From')}<select value={from} onChange={e => setFrom(e.target.value)}><option value="">{t('Anfang der Fahrt', 'Start of the ride')}</option>{stops.map(c => <option key={c.id} value={c.id}>{stopLabel(c)}</option>)}</select></label>
            <label className="field">{t('Bis', 'To')}<select value={to} onChange={e => setTo(e.target.value)}><option value="">{t('Ende der Fahrt', 'End of the ride')}</option>{stops.map(c => <option key={c.id} value={c.id}>{stopLabel(c)}</option>)}</select></label>
        </>}
        <div className="row"><button className="primary" disabled={!valid} onClick={() => addCandidate(range!)}>{t('Video anlegen', 'Create video')}</button>
            {range && valid && <small>{duration(range.t1 - range.t0)} · {km((currentSample(track, range.t1)?.dist ?? 0) - (currentSample(track, range.t0)?.dist ?? 0))}</small>}</div>
    </div>
}

const CandidateCard = ({ candidate: c }: { candidate: Candidate }) => {
    const { track, exported, project: { candidates } } = useStudio()
    const plan = usePlan(c), { picture, lost } = useThumbnail(c)
    const next = candidates.find(o => o.id === c.next)
    const steepest = track && plan?.route ? Math.max(...plan.route.points.map(p => gradientAt(track, currentSample(track, p.t)!.dist))) : 0
    return <div className={`card candidate ${c.enabled ? '' : 'disabled'}`}>
        <input type="checkbox" checked={c.enabled} aria-label={t('Exportieren', 'Export')} title={t('Beim Export dabei', 'Included in the export')} onChange={e => updateCandidate(c.id, { enabled: e.target.checked })} />
        <button className="open" onClick={() => openCandidate(c.id)}>
            {picture ? <img src={picture} alt="" /> : <span className="noimage" />}
            <span><strong>{c.name}</strong>
                {plan?.route ? <small>{km(plan.route.distance)} · {duration(plan.route.duration)} · {num(plan.route.ascent)} {t('hm', 'm up')} · max {num(steepest)}{'\u00a0'}%</small> : <small className="warn">{t('Nichts gefilmt', 'Nothing filmed')}</small>}
                <small>{plan && plan.issues.length > 0 && (plan.open.length ? <b className="warn">{plan.open.length} {plan.open.length === 1 ? t('Aufgabe offen', 'open task') : t('Aufgaben offen', 'open tasks')} </b> : <b className="ok">✓ {t('Aufgaben erledigt', 'tasks done')} </b>)}{exported[c.id] && <b className="ok">✓ {t('exportiert', 'exported')} </b>}{next && `→ ${next.name}`}</small>
                {lost && <small className="warn">{t('Vorschaubild fehlt', 'Preview image is missing')}</small>}</span>
        </button>
        <button className="close static" title={t('Löschen', 'Delete')} onClick={() => removeItem(c.id)}>×</button>
    </div>
}

export const CandidatesPanel = () => {
    const { track, placements, activeId, started, time, project: { candidates } } = useStudio()
    if (!track || !placements.length) return <Info>{t('Zuerst GPX und Aufnahmen einlesen.', 'Load GPX and recordings first.')}</Info>
    const active = candidates.find(c => c.id === activeId)
    if (active) return <CandidateEditor key={active.id} candidate={active} />
    return <>
        <h2>{t('Videos', 'Videos')}</h2>
        <p className="muted">{t('Jedes Video ist ein Stück der Fahrt und wird einzeln exportiert. Anklicken zum Bearbeiten: Start/Ende, Stopps, Aufgaben, Strecke, Angaben, Export. Neu anlegen: in der Aufnahme zum Anfang gehen, „Video hier starten“, dann zum Ende und „Video hier beenden“. Das geht auch mit Rechtsklick in Bild, Karte und Zeitleiste.', 'Every video is a part of the ride and is exported on its own. Click it to edit: start/end, stops, tasks, track, details, export. To create one, go to its start in the recording and press “Start video here”, then go to its end and press “End video here”. A right-click in the picture, map and timeline does the same.')}</p>
        {candidates.map(c => <CandidateCard key={c.id} candidate={c} />)}
        {started !== undefined && <div className="card started"><strong>{t('Neues Video', 'New video')}</strong>
            <small>{t('Start bei', 'Starts at')} {km(currentSample(track, started)!.dist)} · {duration(started - track.t0)}{time > started && ` · ${t('bisher', 'so far')} ${km(currentSample(track, time)!.dist - currentSample(track, started)!.dist)}`}</small>
            <div className="row"><button onClick={() => useStudio.setState({ started: undefined })}>{t('Verwerfen', 'Discard')}</button><button onClick={() => seek(started, true)}>{t('Zum Start', 'Go to the start')}</button></div></div>}
        <NewCandidate />
        <h3>{candidates.length ? t('Neu vorschlagen (ersetzt alle)', 'Suggest again (replaces all)') : t('Automatisch vorschlagen', 'Suggest automatically')}</h3>
        <div className="row wrap">
            <button onClick={() => suggestAgain()}>{t('Ein Video pro Aufnahme', 'One video per recording')}</button>
            <button title={t('Geteilt wird möglichst an einem Stopp', 'Split at a stop if possible')} onClick={() => suggestAgain(HALF_HOUR)}>{t('Videos von etwa 30 min', 'Videos of about 30 min')}</button>
        </div>
        {candidates.length > 1 && <button onClick={chainAll}>{t('Alle als Next-Video verketten', 'Chain all as Next-Video')}</button>}
        {candidates.length > 0 && <><h2>Export</h2><ExportSettingsForm />{exportButtons()}</>}
    </>
}

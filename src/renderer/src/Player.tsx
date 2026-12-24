import { useEffect, useMemo, useRef } from 'react'
import { locate } from '../../core/job'
import { keptIntervals } from '../../core/suggest'
import { gradientAt } from '../../core/track'
import { clock, num, t } from './i18n'
import { openPlaceMenu } from './Menu'
import { activeCandidate, currentSample, endHere, fullRange, seek, sinceZero, startHere, toggleCut, useStudio } from './store'

const Icon = ({ d }: { d: string }) => <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden><path d={d} fill="currentColor" /></svg>

export const Player = () => {
    const { time, playing, skipCuts, placements, project, media, track, tab, step, activeId, speed, started } = useStudio()
    const video = useRef<HTMLVideoElement>(null)
    /** the time the player has set itself: no seek needed */
    const reported = useRef(0)

    const location = locate(placements, time)
    const source = location && media[location.chapter.path]
    const here = project.cuts.filter(c => time >= c.t0 && time < c.t1), cut = here.find(c => c.enabled) ?? here[0]
    const testing = tab === 'candidates' && step === 'test' ? activeCandidate() : undefined
    const skip = skipCuts || !!testing
    const kept = useMemo(() => keptIntervals(testing ?? fullRange(), placements, skip ? project.cuts : []), [placements, project.cuts, skip, track, testing?.t0, testing?.t1])
    const rate = testing ? speed : 1

    // loading another file resets it
    useEffect(() => { if (video.current) { video.current.defaultPlaybackRate = rate; video.current.playbackRate = rate } }, [rate, activeId])

    // changes of the time from outside: show that picture
    useEffect(() => {
        const v = video.current
        if (!v || !location || !source?.url) return
        if (v.dataset.url !== source.url) {
            v.dataset.url = source.url
            v.src = source.url
            v.currentTime = location.time
        }
        else if (!playing || time !== reported.current) {
            if (Math.abs(v.currentTime - location.time) > 0.01) v.currentTime = location.time
        }
        if (playing && v.paused) v.play().catch(() => { /* interrupted by the next seek */ })
    }, [time, source?.url, location?.chapter.path, playing])

    useEffect(() => {
        const v = video.current
        if (!v) return
        if (!playing) { v.pause(); return }
        let frame = 0
        const tick = () => {
            frame = requestAnimationFrame(tick)
            const { time: now, placements } = useStudio.getState()
            const at = locate(placements, now)
            let next = now
            if (at && !v.seeking && v.readyState >= 2) {
                next = at.start + v.currentTime
                if (v.ended) next = at.start + at.chapter.duration + 0.02
            }
            const current = kept.find(k => next < k.t1 - 0.03)
            if (!current) { useStudio.setState({ playing: false }); return }
            if (next < current.t0) { seek(current.t0, true); return }
            if (next !== now) { reported.current = next; seek(next, true) }
        }
        frame = requestAnimationFrame(tick)
        return () => cancelAnimationFrame(frame)
    }, [playing, kept])

    const s = currentSample(track, time)
    const slope = track && s ? gradientAt(track, s.dist) : 0

    return <section className="player">
        <div className="screen" onContextMenu={e => { e.preventDefault(); if (track && tab === 'candidates' && !testing) openPlaceMenu(e, time, true) }}>
            <video ref={video} muted playsInline preload="auto" style={{ visibility: location && source?.url ? 'visible' : 'hidden' }} />
            {!location && <p className="overlay">{placements.length ? t('Kamera war hier aus', 'Camera was off here') : t('Noch keine Aufnahme geladen', 'No recording loaded yet')}</p>}
            {location && !source?.url && <p className="overlay">{source?.error ?? `${t('Vorschau wird erstellt', 'Creating the preview')} … ${num((source?.progress ?? 0) * 100)} %`}</p>}
            {cut && <button className={`badge cut ${cut.enabled ? 'on' : ''}`} onClick={() => toggleCut(cut.id)}>{cut.enabled ? `✂ ${t('wird entfernt', 'will be removed')} · ${t('behalten', 'keep')}` : `${t('Stopp', 'Stop')} · ✂ ${t('entfernen', 'remove')}`}</button>}
            {s && <span className="badge values">{num(s.speed * 3.6, 1)} km/h · {num(s.ele)} m · {num(slope, 1)} %</span>}
        </div>
        <div className="controls">
            <button className="icon" title={t('Start/Pause (Leertaste)', 'Play/pause (space)')} disabled={!placements.length} onClick={() => useStudio.setState({ playing: !playing })}>
                <Icon d={playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4l13 8-13 8z'} />
            </button>
            {[-10, -1, 1, 10].map(d => <button key={d} onClick={() => seek(time + d, true)}>{d > 0 ? '+' : '−'}{Math.abs(d)} s</button>)}
            <button title={t('Einzelbild (Alt+Pfeil)', 'Single frame (Alt+arrow)')} onClick={() => seek(time + 1 / 30, true)}>+1 {t('Bild', 'frame')}</button>
            {!testing && <label><input type="checkbox" checked={skipCuts} onChange={e => useStudio.setState({ skipCuts: e.target.checked })} />{t('Schnitte überspringen', 'Skip cuts')}</label>}
            <output>{track || placements.length ? <>{sinceZero(time)} <small>{clock(time)}</small></> : '–:––'}</output>
            {tab === 'candidates' && !testing && track && <span className="row edges">
                <button onClick={() => startHere()}>{t('Video hier starten', 'Start video here')}</button>
                <button className={started !== undefined && !activeId ? 'primary' : ''} disabled={!activeId && started === undefined} onClick={() => endHere()}>{t('Video hier beenden', 'End video here')}</button>
            </span>}
        </div>
    </section>
}

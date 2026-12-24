import { useState } from 'react'
import { BITRATE_RANGE, BUILT_IN, CRF_RANGE, FRAME_RATES, HEIGHTS, sameSettings } from '../../core/presets'
import type { ExportSettings } from '../../core/types'
import { num, t } from './i18n'
import { deletePreset, edit, savePreset, setDefaultPreset, useStudio } from './store'
import { Slider } from './widgets'

const builtIn = (): [keyof typeof BUILT_IN, string][] => [
    ['standard', t('Standard (1080p)', 'Standard (1080p)')], ['small', t('Kleine Datei (720p)', 'Small file (720p)')], ['high', t('Hohe Qualität (1080p)', 'High quality (1080p)')],
    ['uhd', '4K (2160p)'], ['fast', t('Schnell, mit Grafikkarte (1080p)', 'Fast, with graphics card (1080p)')], ['h265', t('H.265, kleinere Datei (1080p)', 'H.265, smaller file (1080p)')]
]

/** `seconds`: length of the video, for the size of the file */
export const ExportSettingsForm = ({ seconds }: { seconds?: number }) => {
    const { project: { exportSettings: s }, placements, exportProgress, presets, defaultPreset } = useStudio()
    const [name, setName] = useState<string>()
    const set = (change: Partial<ExportSettings>, group?: string) => edit({ exportSettings: { ...s, ...change } }, group)
    const source = placements[0]?.rec.chapters[0]
    const wide = source && Math.abs(source.width / source.height - 16 / 9) > 0.02
    const mine = presets.find(p => sameSettings(p.settings, s)), standard = builtIn().find(([id]) => sameSettings(BUILT_IN[id], s))
    const choose = (id: string) => { const settings = presets.find(p => p.id === id)?.settings ?? BUILT_IN[id as keyof typeof BUILT_IN]; if (settings) edit({ exportSettings: settings }) }
    const save = () => { if (name?.trim()) savePreset(name.trim(), s); setName(undefined) }
    return <fieldset disabled={!!exportProgress}>
        <label className="field">{t('Vorlage', 'Preset')}<select aria-label={t('Vorlage', 'Preset')} value={mine?.id ?? standard?.[0] ?? ''} onChange={e => choose(e.target.value)}>
            {!mine && !standard && <option value="">{t('Eigene Einstellungen', 'Your own settings')}</option>}
            {presets.length > 0 && <optgroup label={t('Eigene Vorlagen', 'Your presets')}>{presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>}
            <optgroup label={t('Mitgeliefert', 'Built in')}>{builtIn().map(([id, label]) => <option key={id} value={id}>{label}</option>)}</optgroup></select></label>
        {mine && <div className="row"><label className="radio"><input type="checkbox" checked={mine.id === defaultPreset} onChange={e => setDefaultPreset(e.target.checked ? mine.id : undefined)} />{t('Für neue Projekte', 'For new projects')}</label>
            <button className="right" onClick={() => deletePreset(mine.id)}>{t('Vorlage löschen', 'Delete preset')}</button></div>}
        <details><summary>{t('Einstellungen anpassen', 'Adjust the settings')}</summary>
            <label className="field">{t('Format', 'Format')}<select value={s.codec} onChange={e => set({ codec: e.target.value as ExportSettings['codec'], crf: Math.min(CRF_RANGE[1], Math.max(CRF_RANGE[0], s.crf + (e.target.value === 'h265' ? 3 : -3))) })}>
                <option value="h264">{t('H.264 (läuft überall)', 'H.264 (plays everywhere)')}</option><option value="h265">H.265 / HEVC</option></select></label>
            {s.codec === 'h265' && <p className="muted">{t('Kleinere Datei, aber nicht jedes Gerät kann H.265 abspielen. Bitte erst mit einem kurzen Kandidaten in Incyclist testen.', 'Smaller file, but not every device can play H.265. Please test it in Incyclist with a short candidate first.')}</p>}
            <label className="field">{t('Auflösung', 'Resolution')}<select value={s.height} onChange={e => set({ height: Number(e.target.value) as ExportSettings['height'] })}>
                {HEIGHTS.map(h => <option key={h} value={h}>{h === 0 ? t('Wie aufgenommen', 'As recorded') : h === 2160 ? '4K (2160p)' : `${h}p`}</option>)}</select></label>
            <label className="field">{t('Bildrate', 'Frame rate')}<select value={s.fps} onChange={e => set({ fps: Number(e.target.value) as ExportSettings['fps'] })}>
                {FRAME_RATES.map(f => <option key={f} value={f} disabled={!!source && f > source.fps * 1.01}>{f ? `${f} fps` : t('Automatisch (24–30 fps)', 'Automatic (24–30 fps)')}</option>)}</select></label>
            <label className="field">{t('Dateigröße', 'File size')}<select value={s.mode} onChange={e => set({ mode: e.target.value as ExportSettings['mode'] })}>
                <option value="quality">{t('Nach Qualität', 'By quality')}</option><option value="bitrate">{t('Nach Bitrate', 'By bitrate')}</option></select></label>
            {s.mode === 'quality'
                ? <Slider label={t('Qualität (kleiner = besser)', 'Quality (lower = better)')} value={s.crf} min={CRF_RANGE[0]} max={CRF_RANGE[1]} unit="CRF" onChange={crf => set({ crf }, 'crf')} />
                : <label className="field">{t('Bitrate', 'Bitrate')}<span className="row"><input type="number" aria-label={t('Bitrate', 'Bitrate')} min={BITRATE_RANGE[0]} max={BITRATE_RANGE[1]} key={s.bitrate} defaultValue={s.bitrate} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
                    onBlur={e => { const v = Number(e.target.value); if (v) set({ bitrate: Math.min(BITRATE_RANGE[1], Math.max(BITRATE_RANGE[0], v)) }) }} /> Mbit/s</span></label>}
            {s.mode === 'bitrate' && <p className="muted">≈ {num(s.bitrate * (seconds ?? 600) / 8)} MB {seconds === undefined && t('pro 10 Minuten', 'per 10 minutes')}</p>}
            <label className="field">{t('Berechnung', 'Encoding')}<select value={s.encoder} onChange={e => set({ encoder: e.target.value as ExportSettings['encoder'] })}>
                <option value="software">{t('Software (beste Qualität)', 'Software (best quality)')}</option><option value="hardware">{t('Grafikkarte (schneller)', 'Graphics card (faster)')}</option></select></label>
            {s.encoder === 'software' && <label className="field">{t('Tempo', 'Speed')}<select value={s.speed} onChange={e => set({ speed: e.target.value as ExportSettings['speed'] })}>
                <option value="fast">{t('Schnell', 'Fast')}</option><option value="medium">{t('Mittel', 'Medium')}</option><option value="slow">{t('Langsam (kleinere Datei)', 'Slow (smaller file)')}</option></select></label>}
            {wide && <label className="radio"><input type="checkbox" checked={s.cropTo16x9} onChange={e => set({ cropTo16x9: e.target.checked })} />{t('Auf 16:9 zuschneiden', 'Crop to 16:9')}</label>}
            {name === undefined
                ? <button onClick={() => setName(mine?.name ?? '')}>{t('Als Vorlage speichern …', 'Save as preset …')}</button>
                : <div className="row"><input autoFocus value={name} aria-label={t('Name der Vorlage', 'Name of the preset')} placeholder={t('Name der Vorlage', 'Name of the preset')} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setName(undefined) }} />
                    <button className="primary" disabled={!name.trim()} onClick={save}>{presets.some(p => p.name === name.trim()) ? t('Ersetzen', 'Replace') : t('Speichern', 'Save')}</button></div>}
        </details>
    </fieldset>
}

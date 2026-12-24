import { type DragEvent, useEffect, useState } from 'react'
import type { Project } from '../../core/types'
import { getLang, setLang, t } from './i18n'
import { MapView } from './MapView'
import { CandidatesPanel, FilesPanel, SyncPanel } from './Panels'
import { Player } from './Player'
import { ProfileView } from './ProfileView'
import { addCandidate, addCut, addFiles, dismiss, listenToMain, loadPresets, openProject, openTab, redo, removeItem, restoreAutosave, saveProject, seek, type Tab, undo, useStudio } from './store'
import { Timeline } from './Timeline'

const PANELS: Record<Tab, () => React.ReactNode> = { files: FilesPanel, sync: SyncPanel, candidates: CandidatesPanel }

const onKey = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement
    const typing = target.matches('input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea, select')
    const { time, playing, selection, selectedId, tab, activeId } = useStudio.getState()
    const ctrl = e.ctrlKey || e.metaKey, key = e.key.toLowerCase()
    if (ctrl && key === 's') { e.preventDefault(); void saveProject(); return }
    if (typing) return
    const actions: Record<string, () => void> = ctrl
        ? { z: () => e.shiftKey ? redo() : undo(), y: redo }
        : {
            ' ': () => useStudio.setState({ playing: !playing }),
            arrowleft: () => seek(time - (e.altKey ? 1 / 30 : e.shiftKey ? 10 : 1), true),
            arrowright: () => seek(time + (e.altKey ? 1 / 30 : e.shiftKey ? 10 : 1), true),
            i: () => useStudio.setState({ selection: { t0: time, t1: Math.max(time + 1, selection?.t1 ?? 0) } }),
            o: () => useStudio.setState({ selection: { t0: Math.min(time - 1, selection?.t0 ?? time - 1), t1: time } }),
            x: () => selection && addCut(selection),
            s: () => { if (selection && !(tab === 'candidates' && activeId)) { addCandidate(selection); useStudio.setState({ selection: undefined }) } },
            delete: () => selectedId && removeItem(selectedId),
            backspace: () => selectedId && removeItem(selectedId),
            escape: () => useStudio.setState({ selection: undefined, selectedId: undefined, tool: 'select' })
        }
    if (actions[key]) { e.preventDefault(); actions[key]() }
}

export const App = () => {
    const { tab, busy, messages, project, file, undoStack, redoStack, recordings, track, step, activeId } = useStudio()
    const [, render] = useState(0)
    const [autosave, setAutosave] = useState<string>()
    const Panel = PANELS[tab]

    useEffect(() => {
        const off = listenToMain()
        window.addEventListener('keydown', onKey)
        void loadPresets()
        void window.studio.loadAutosave().then(json => {
            try { if (json && (JSON.parse(json) as Project).videoFiles.length) setAutosave(json) }
            catch { /* damaged: ignore */ }
        })
        return () => { off(); window.removeEventListener('keydown', onKey) }
    }, [])

    const drop = (e: DragEvent) => {
        e.preventDefault()
        void addFiles([...e.dataTransfer.files].map(f => window.studio.pathOf(f)))
    }
    const tabs: [Tab, string][] = [['files', t('Einlesen', 'Load')], ['sync', t('Referenzpunkt', 'Reference point')], ['candidates', t('Kandidaten', 'Candidates')]]
    const empty = !recordings.length && !track
    const testing = tab === 'candidates' && step === 'test' ? project.candidates.find(c => c.id === activeId) : undefined

    return <div className={`app ${testing ? 'testing' : ''}`} onDragOver={e => e.preventDefault()} onDrop={drop}>
        <header>
            <h1>Incyclist Video Studio</h1>
            <span className="muted">{file?.split(/[\\/]/).at(-1)}</span>
            <button onClick={undo} disabled={!undoStack.length}>{t('Rückgängig', 'Undo')}</button>
            <button onClick={redo} disabled={!redoStack.length}>{t('Wiederholen', 'Redo')}</button>
            <button onClick={openProject}>{t('Projekt öffnen …', 'Open project …')}</button>
            <button onClick={saveProject} disabled={!project.videoFiles.length && !project.gpxFile}>{t('Speichern', 'Save')}</button>
            <button onClick={() => { setLang(getLang() === 'de' ? 'en' : 'de'); render(n => n + 1); useStudio.setState({}) }}>{getLang() === 'de' ? 'English' : 'Deutsch'}</button>
        </header>
        <Player />
        <MapView />
        <aside>
            <nav>{tabs.map(([id, label], i) => <button key={id} className={tab === id ? 'active' : ''} onClick={() => openTab(id)}><b>{i + 1}</b> {label}</button>)}</nav>
            <div className="panel" key={tab}>
                {empty && autosave && tab === 'files' && <p className="info good">{t('Es gibt ein nicht abgeschlossenes Projekt.', 'There is an unfinished project.')} <button onClick={() => { void restoreAutosave(autosave); setAutosave(undefined) }}>{t('Fortsetzen', 'Continue')}</button></p>}
                <Panel />
            </div>
        </aside>
        {testing ? <ProfileView candidate={testing} /> : <Timeline />}
        {busy && <div className="busy"><p>{busy}</p></div>}
        <div className="messages" role="alert">{messages.map(m => <p key={m.id} className={m.good ? 'good' : ''}>{m.text}<button className="close static" onClick={() => dismiss(m.id)}>×</button></p>)}</div>
    </div>
}

import L from 'leaflet'
import { useEffect, useRef, useState } from 'react'
import { LocalPlane } from '../../core/geo'
import { keptIntervals } from '../../core/suggest'
import { nearestTime, type RideTrack } from '../../core/track'
import type { Interval } from '../../core/types'
import { t } from './i18n'
import { addCorrection, currentSample, matchTime, seek, useStudio } from './store'

const line = (track: RideTrack, { t0, t1 }: Interval): L.LatLngTuple[] => {
    const res: L.LatLngTuple[] = []
    for (let i = Math.max(0, Math.floor(t0 - track.t0)); i <= Math.min(track.lat.length - 1, Math.ceil(t1 - track.t0)); i++) res.push([track.lat[i], track.lng[i]])
    return res
}

export const MapView = () => {
    const { track, points, placements, project, time, tool, selection } = useStudio()
    const box = useRef<HTMLDivElement>(null)
    const map = useRef<L.Map>(undefined)
    const layers = useRef<L.LayerGroup>(undefined)
    const marker = useRef<L.Marker>(undefined)
    const fitted = useRef<unknown>(undefined)
    const [radius, setRadius] = useState(10)
    const [showRaw, setShowRaw] = useState(true)
    const radiusRef = useRef(radius)
    radiusRef.current = radius

    useEffect(() => {
        const m = L.map(box.current!, { preferCanvas: true, zoomControl: true }).setView([50, 9], 5)
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>' }).addTo(m)
        m.attributionControl.setPrefix(false)
        layers.current = L.layerGroup().addTo(m)
        marker.current = L.marker([0, 0], { icon: L.divIcon({ className: 'bike', iconSize: [18, 18] }), zIndexOffset: 1000 })
        marker.current.on('dragend', () => {
            const { track, time } = useStudio.getState()
            const from = currentSample(track, time)
            if (!from) return
            const to = marker.current!.getLatLng(), plane = new LocalPlane(from.lat, from.lng)
            addCorrection({ kind: 'move', t: time, radius: radiusRef.current, east: plane.x(to.lng), north: plane.y(to.lat) })
        })
        m.on('click', e => {
            const { track, tool, time } = useStudio.getState()
            if (!track) return
            const target = nearestTime(track, e.latlng.lat, e.latlng.lng, time)
            if (tool === 'match') matchTime(target)
            else seek(target, true)
        })
        const observer = new ResizeObserver(() => m.invalidateSize())
        observer.observe(box.current!)
        map.current = m
        return () => { observer.disconnect(); m.remove() }
    }, [])

    useEffect(() => {
        const group = layers.current!
        group.clearLayers()
        if (!track) return
        const add = (range: Interval, style: L.PolylineOptions) => L.polyline(line(track, range), { interactive: false, ...style }).addTo(group)
        if (showRaw) L.polyline(points.map(p => [p.lat, p.lng] as L.LatLngTuple), { color: '#c0392b', weight: 1.5, opacity: 0.75, interactive: false }).addTo(group)
        add({ t0: track.t0, t1: track.t1 }, { color: '#44505c', weight: 3, opacity: 0.8 })
        for (const k of keptIntervals({ t0: track.t0, t1: track.t1 }, placements, [])) add(k, { color: '#1d7fd1', weight: 4 })
        for (const s of project.segments.filter(s => s.enabled)) for (const k of keptIntervals(s, placements, project.cuts)) add(k, { color: '#1f9d55', weight: 5 })
        for (const c of project.cuts.filter(c => c.enabled)) add(c, { color: '#e67e22', weight: 6 })
        if (selection) add(selection, { color: '#f1c40f', weight: 7, opacity: 0.8 })
    }, [track, points, placements, project.segments, project.cuts, selection, showRaw])

    useEffect(() => {
        if (!track || fitted.current === points) return
        fitted.current = points
        map.current!.fitBounds(L.latLngBounds(line(track, { t0: track.t0, t1: track.t1 })), { padding: [20, 20] })
    }, [track, points])

    useEffect(() => {
        const s = currentSample(track, time), m = marker.current!
        if (!s) { m.remove(); return }
        m.setLatLng([s.lat, s.lng]).addTo(map.current!)
        if (!map.current!.getBounds().contains([s.lat, s.lng])) map.current!.panTo([s.lat, s.lng], { animate: false })
    }, [track, time])

    useEffect(() => {
        const m = marker.current!
        if (!track) return
        if (tool === 'move') m.dragging?.enable()
        else m.dragging?.disable()
        m.getElement()?.classList.toggle('movable', tool === 'move')
    }, [tool, track, time])

    return <section className="map">
        <div ref={box} className={`leaflet ${tool}`} />
        {track && <div className="map-tools">
            <label><input type="checkbox" checked={showRaw} onChange={e => setShowRaw(e.target.checked)} />{t('GPS-Rohdaten', 'Raw GPS')}</label>
            {tool === 'move' && <label>{t('Wirkung', 'Range')} ±{radius} s<input type="range" min={3} max={60} value={radius} onChange={e => setRadius(Number(e.target.value))} /></label>}
        </div>}
        {tool !== 'select' && <p className="hint">
            {tool === 'move' ? t('Gelben Punkt an die richtige Stelle ziehen', 'Drag the yellow dot to the right place') : t('Auf die Stelle klicken, die im Video zu sehen ist', 'Click the place that is visible in the video')}
            <button onClick={() => useStudio.setState({ tool: 'select' })}>{t('Fertig', 'Done')}</button>
        </p>}
    </section>
}

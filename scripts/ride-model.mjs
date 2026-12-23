// A simulated ride with known truth: three traffic lights, a break with the camera switched off, and a poor GPS recording.
const mulberry = seed => () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
}
const gaussian = rnd => () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd())

export const START = Date.UTC(2026, 5, 14, 8, 0, 0) / 1000
const LAT = 50.8021, LNG = 8.7667
const LENGTH = 7000
/** position (m) and duration (s) of the stops; the last one is the break */
export const LIGHTS = [{ s: 900, wait: 25 }, { s: 2300, wait: 40 }, { s: 5200, wait: 16 }]
const BREAK = { s: 3600, wait: 300 }
/** the camera is switched off here and on again there, although the bike moves on in between */
const CAMERA_OFF = 3200, CAMERA_ON = 3650

export const elevation = s => 210 + 45 * Math.sin(s / 1100) + 6 * Math.sin(s / 260)

export const simulate = () => {
    const dt = 0.1
    const stops = [...LIGHTS, BREAK].sort((a, b) => a.s - b.s)
    const samples = []
    let s = 0, v = 0, x = 0, y = 0, waited = 0, next = 0
    for (let t = 0; s < LENGTH; t += dt) {
        const stop = stops[next]
        const cruise = 8 + 2 * Math.sin(s / 400) - 25 * (elevation(s + 5) - elevation(s - 5)) / 10
        let target = Math.max(3.5, cruise)
        if (stop) target = Math.min(target, Math.sqrt(Math.max(0, 2 * 1.2 * (stop.s - s))))
        if (stop && stop.s - s < 0.3) {
            v = 0
            waited += dt
            if (waited >= stop.wait) { waited = 0; next++; }
        }
        else v += Math.max(-2 * dt, Math.min(0.7 * dt, target - v))
        const heading = 0.6 + 1.1 * Math.sin(s / 330) + 0.9 * Math.tanh((s % 1500 - 750) / 12)
        s += v * dt; x += v * dt * Math.sin(heading); y += v * dt * Math.cos(heading)
        samples.push({ t: START + t, s, v, x, y })
    }
    const kx = 6371008.8 * Math.PI / 180
    const at = t => {
        const p = Math.min(samples.length - 1.001, Math.max(0, (t - START) / dt)), i = Math.floor(p), u = p - i
        const a = samples[i], b = samples[i + 1], mix = k => a[k] + (b[k] - a[k]) * u
        return { t, s: mix('s'), v: mix('v'), x: mix('x'), y: mix('y'), lat: LAT + mix('y') / kx, lng: LNG + mix('x') / (kx * Math.cos(LAT * Math.PI / 180)), ele: elevation(mix('s')) }
    }
    const timeOf = dist => samples.find(p => p.s >= dist).t
    return {
        at, end: samples.at(-1).t, length: samples.at(-1).s,
        clips: [{ t0: START + 12.3, t1: timeOf(CAMERA_OFF) }, { t0: timeOf(CAMERA_ON), t1: samples.at(-1).t - 8 }]
    }
}

/** what the GPS computer makes of it */
export const recordGps = (ride, seed = 7) => {
    const rnd = mulberry(seed), g = gaussian(rnd)
    const points = []
    let ex = 0, ey = 0
    const k = Math.exp(-1 / 30)
    for (let i = 0; START + i <= ride.end; i++) {
        const t = START + i, p = ride.at(t)
        ex = ex * k + 3.5 * Math.sqrt(1 - k * k) * g(); ey = ey * k + 3.5 * Math.sqrt(1 - k * k) * g()
        if (i > 420 && i < 436) continue                             // no reception
        const spike = i % 197 === 100 ? 70 : 0, eleSpike = i % 151 === 75 ? 28 : 0
        const north = ey + 1.2 * g() + spike, east = ex + 1.2 * g() - spike / 2
        const ele = p.ele + 6 * Math.sin(i / 260) + 0.5 * g() + eleSpike
        points.push({ t, lat: p.lat + north / 111195, lng: p.lng + east / (111195 * Math.cos(p.lat * Math.PI / 180)), ele: Math.round(ele * 5) / 5 })
    }
    return points
}

export const gpxOf = points => `<?xml version="1.0" encoding="UTF-8"?>
<gpx creator="Garmin Connect" version="1.1" xmlns="http://www.topografix.com/GPX/1/1" xmlns:ns3="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
  <metadata><time>${new Date(points[0].t * 1000).toISOString()}</time></metadata>
  <trk><name>Testfahrt Marburg</name><trkseg>
${points.map(p => `    <trkpt lat="${p.lat.toFixed(9)}" lon="${p.lng.toFixed(9)}"><ele>${p.ele.toFixed(1)}</ele><time>${new Date(p.t * 1000).toISOString()}</time><extensions><ns3:TrackPointExtension><ns3:hr>140</ns3:hr></ns3:TrackPointExtension></extensions></trkpt>`).join('\n')}
  </trkseg></trk>
</gpx>
`

/** The barcode in the video: ride time in 1/100 s as 24 bits, preceded by a white and a black block */
export const BLOCKS = 26
export const encodeTime = t => {
    const v = Math.round((t - START) * 100)
    return [1, 0, ...Array.from({ length: 24 }, (_, i) => v >> (23 - i) & 1)]
}
export const decodeTime = bits => bits[0] === 1 && bits[1] === 0 ? START + bits.slice(2).reduce((v, b) => v * 2 + b, 0) / 100 : undefined

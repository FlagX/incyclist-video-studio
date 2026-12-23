import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { nativeImage, net } from 'electron'

/** Open terrain tiles (SRTM, EU-DEM, ...), see https://registry.opendata.aws/terrain-tiles/ */
const SERVER = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium'
const ZOOM = 13
const SIZE = 256

type Tile = (x: number, y: number) => number

const loadTile = async (x: number, y: number, dir: string): Promise<Tile> => {
    const file = path.join(dir, `${ZOOM}-${x}-${y}.png`)
    let png: Buffer
    try { png = await readFile(file) }
    catch {
        const res = await net.fetch(`${SERVER}/${ZOOM}/${x}/${y}.png`, { signal: AbortSignal.timeout(20_000) })
        if (!res.ok) throw new Error(`Terrain server: HTTP ${res.status}`)
        png = Buffer.from(await res.arrayBuffer())
        await mkdir(dir, { recursive: true })
        await writeFile(file, png)
    }
    const image = nativeImage.createFromBuffer(png)
    if (image.getSize().width !== SIZE) throw new Error('Terrain server: unexpected data')
    const bgra = image.toBitmap()
    return (px, py) => {
        const o = (Math.min(SIZE - 1, py) * SIZE + Math.min(SIZE - 1, px)) * 4
        return bgra[o + 2] * 256 + bgra[o + 1] + bgra[o] / 256 - 32768
    }
}

export const terrainElevations = async (points: { t: number, lat: number, lng: number }[], dir: string) => {
    const located = points.map(p => {
        const n = 2 ** ZOOM, rad = p.lat * Math.PI / 180
        const x = (p.lng + 180) / 360 * n, y = (1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2 * n
        return { t: p.t, x, y, key: `${Math.floor(x)}/${Math.floor(y)}` }
    })
    const keys = [...new Set(located.map(p => p.key))]
    const tiles = new Map<string, Tile>()
    // a few at a time, to be nice to the server
    for (let i = 0; i < keys.length; i += 6) {
        await Promise.all(keys.slice(i, i + 6).map(async key => {
            const [x, y] = key.split('/').map(Number)
            tiles.set(key, await loadTile(x, y, dir))
        }))
    }
    return located.map(({ t, x, y, key }) => {
        const tile = tiles.get(key)!
        const px = (x % 1) * SIZE, py = (y % 1) * SIZE, ix = Math.floor(px), iy = Math.floor(py), u = px - ix, v = py - iy
        const top = tile(ix, iy) * (1 - u) + tile(ix + 1, iy) * u, bottom = tile(ix, iy + 1) * (1 - u) + tile(ix + 1, iy + 1) * u
        return { t, ele: top * (1 - v) + bottom * v }
    })
}

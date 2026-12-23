const R = 6371008.8
const RAD = Math.PI / 180

export const distanceBetween = (a: { lat: number, lng: number }, b: { lat: number, lng: number }): number => {
    const dLat = (b.lat - a.lat) * RAD
    const dLng = (b.lng - a.lng) * RAD
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLng / 2) ** 2
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Local plane in metres around an origin. Accurate enough (<0.1%) for the extent of a bike ride. */
export class LocalPlane {
    private readonly kx: number
    private readonly ky = R * RAD

    constructor(private readonly lat0: number, private readonly lng0: number) {
        this.kx = R * RAD * Math.cos(lat0 * RAD)
    }
    x(lng: number) { return (lng - this.lng0) * this.kx }
    y(lat: number) { return (lat - this.lat0) * this.ky }
    lng(x: number) { return this.lng0 + x / this.kx }
    lat(y: number) { return this.lat0 + y / this.ky }
}

export type Lang = 'de' | 'en'

let lang: Lang = (localStorage.getItem('lang') as Lang | null) ?? (navigator.language.startsWith('de') ? 'de' : 'en')
export const getLang = () => lang
export const setLang = (l: Lang) => { lang = l; localStorage.setItem('lang', l) }

export const t = (de: string, en: string) => lang === 'de' ? de : en

export const num = (v: number, digits = 0) => v.toLocaleString(lang, { minimumFractionDigits: digits, maximumFractionDigits: digits })
export const km = (m: number) => `${num(m / 1000, 1)} km`
export const duration = (s: number) => {
    const v = Math.max(0, Math.round(s)), h = Math.floor(v / 3600), m = Math.floor(v / 60) % 60
    return `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(v % 60).padStart(2, '0')}`
}
/** like the file managers of macOS and Linux: 1 GB = 1000 MB */
const inUnit = (bytes: number, unit: 'GB' | 'MB') => { const v = bytes / (unit === 'GB' ? 1e9 : 1e6); return num(v, unit === 'GB' && v < 10 ? 1 : 0) }
const unitOf = (bytes: number) => bytes >= 1e9 ? 'GB' as const : 'MB' as const
export const fileSize = (bytes: number) => `${inUnit(bytes, unitOf(bytes))} ${unitOf(bytes)}`
export const sizeRange = ({ low, high }: { low: number, high: number }) => `${inUnit(low, unitOf(high))}–${inUnit(high, unitOf(high))} ${unitOf(high)}`
/** time left, not more precise than it is */
export const roughly = (s: number) => s < 60 ? t('weniger als 1 min', 'less than 1 min') : s < 5400 ? `${t('etwa', 'about')} ${num(Math.ceil(s / 60))} min` : `${t('etwa', 'about')} ${num(s / 3600, 1)} h`
export const clock = (time: number) => new Date(time * 1000).toLocaleTimeString(lang)

/** 1:23:45, 23:45 or 45 -> seconds */
export const parseDuration = (text: string): number | undefined => {
    const parts = text.trim().split(':').map(p => /^\d+([.,]\d+)?$/.test(p) ? Number(p.replace(',', '.')) : Number.NaN)
    return parts.length > 3 || parts.some(Number.isNaN) ? undefined : parts.reduce((s, p) => s * 60 + p, 0)
}

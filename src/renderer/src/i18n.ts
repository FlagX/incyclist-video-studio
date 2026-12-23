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
export const clock = (time: number) => new Date(time * 1000).toLocaleTimeString(lang)

/** 1:23:45, 23:45 or 45 -> seconds */
export const parseDuration = (text: string): number | undefined => {
    const parts = text.trim().split(':').map(p => /^\d+([.,]\d+)?$/.test(p) ? Number(p.replace(',', '.')) : Number.NaN)
    return parts.length > 3 || parts.some(Number.isNaN) ? undefined : parts.reduce((s, p) => s * 60 + p, 0)
}

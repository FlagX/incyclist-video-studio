/** Flat is neutral, uphill gets brighter violet, downhill brighter teal. Amber is kept for what needs a decision */
export const GRADIENTS = [
    { from: -Infinity, color: '#6fd3c8', label: '< −6 %' },
    { from: -6, color: '#3d8f88', label: '−6 … −2 %' },
    { from: -2, color: '#5b6672', label: '±2 %' },
    { from: 2, color: '#6a5a94', label: '2 … 5 %' },
    { from: 5, color: '#8a72c4', label: '5 … 8 %' },
    { from: 8, color: '#b49ae8', label: '8 … 12 %' },
    { from: 12, color: '#e2d6ff', label: '> 12 %' }
]
export const gradientColor = (percent: number) => GRADIENTS.findLast(g => percent >= g.from)!.color

/** Flat is neutral, uphill gets brighter orange, downhill brighter teal */
export const GRADIENTS = [
    { from: -Infinity, color: '#6fd3c8', label: '< −6 %' },
    { from: -6, color: '#3d8f88', label: '−6 … −2 %' },
    { from: -2, color: '#5b6672', label: '±2 %' },
    { from: 2, color: '#8f5a35', label: '2 … 5 %' },
    { from: 5, color: '#cf742f', label: '5 … 8 %' },
    { from: 8, color: '#ffa552', label: '8 … 12 %' },
    { from: 12, color: '#ffe0bd', label: '> 12 %' }
]
export const gradientColor = (percent: number) => GRADIENTS.findLast(g => percent >= g.from)!.color

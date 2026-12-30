export type OpeningInput = { label: string; width: string; height: string }
export type AufmassInput = { width: string; height: string; openings: OpeningInput[] }
const labels = ['Tür', 'Fenster', 'Sonstiger Abzug']

function millimeters(value: unknown): number {
  if (typeof value !== 'string' || value.length > 12 || !/^\d{1,2}(?:[.,]\d{1,3})?$/.test(value.trim())) throw Error('Maße bitte in Metern mit höchstens drei Nachkommastellen eingeben.')
  const [whole, fraction=''] = value.trim().replace(',', '.').split('.')
  const mm = Number(whole) * 1000 + Number(fraction.padEnd(3, '0'))
  if (mm <= 0 || mm > 50000) throw Error('Jedes Maß muss größer als 0 und höchstens 50 m sein.')
  return mm
}

export function calculateAufmass(input: unknown) {
  if (!input || typeof input !== 'object') throw Error('Aufmaß fehlt.')
  const data = input as AufmassInput
  if (!Array.isArray(data.openings) || data.openings.length > 30) throw Error('Bitte höchstens 30 Öffnungen erfassen.')
  const width = millimeters(data.width)
  const height = millimeters(data.height)
  const wallArea = width * height
  const openings = data.openings.map((item, index) => {
    if (!item || !labels.includes(item.label)) throw Error(`Öffnung ${index+1}: ungültige Art.`)
    const w=millimeters(item.width), h=millimeters(item.height)
    if(w>width || h>height) throw Error(`Öffnung ${index+1} ist größer als die Wand.`)
    return { label:item.label, width_mm:w, height_mm:h, area_mm2:w*h }
  })
  const deductions = openings.reduce((sum, item)=>sum+item.area_mm2,0)
  if(deductions>wallArea) throw Error('Die Abzüge sind größer als die gesamte Wandfläche.')
  return { width_mm:width,height_mm:height,wall_area_mm2:wallArea,openings,deductions_mm2: deductions,net_area_mm2:wallArea-deductions }
}

export function formatArea(mm2: number) {
  return (mm2/1000000).toLocaleString('de-DE',{minimumFractionDigits:2,maximumFractionDigits:6})
}

export function aufmassSummary(result: ReturnType<typeof calculateAufmass>): string {
  const meter=(mm:number)=>(mm/1000).toLocaleString('de-DE',{maximumFractionDigits:3})
  return [
    'Aufmaß – ungeprüfter Entwurf; manuell eingegebene Maße.',
    `Hauptwand: ${meter(result.width_mm)} m × ${meter(result.height_mm)} m = ${formatArea(result.wall_area_mm2)} m²`,
    ...result.openings.map((x,i)=>`Abzug ${i+1} (${x.label}): ${meter(x.width_mm)} m × ${meter(x.height_mm)} m = ${formatArea(x.area_mm2)} m²`),
    `Summe Abzüge: ${formatArea(result.deductions_mm2)} m²`,
    `Rechnerische Nettofläche: ${formatArea(result.net_area_mm2)} m²`,
    'Maße, Lage und mögliche Überlappungen der Öffnungen sowie Abrechnungsregeln sind fachlich zu prüfen. Keine Freigabe, keine Abrechnung.',
  ].join('\n')
}

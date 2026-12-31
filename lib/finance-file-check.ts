import { clientUploadContentType, hasMatchingUploadContent } from './client-portal-upload'

export const MAX_FINANCE_FILE_BYTES = 10 * 1024 * 1024
export type FinanceCheckMode = 'invoice' | 'receipt'
export type FinanceFileResult = { contentType: string; format: string; notice: string }

export function inspectFinanceFile(mode: FinanceCheckMode, name: string, mime: string, bytes: Uint8Array): FinanceFileResult {
  if (!bytes.length) throw new Error('Die Datei ist leer.')
  if (bytes.length > MAX_FINANCE_FILE_BYTES) throw new Error('Die Datei ist größer als 10 MB.')
  const inferred = /\.pdf$/i.test(name) ? 'application/pdf'
    : /\.xml$/i.test(name) ? 'application/xml'
    : /\.jpe?g$/i.test(name) ? 'image/jpeg'
    : /\.png$/i.test(name) ? 'image/png'
    : /\.webp$/i.test(name) ? 'image/webp' : ''
  const type = mime.trim().toLowerCase()
  const contentType = clientUploadContentType(name, (!type || type === 'application/octet-stream') ? inferred : type)
  const permitted = mode === 'invoice' ? ['application/xml', 'application/pdf'] : ['application/pdf','image/jpeg','image/png','image/webp']
  if (!contentType || !permitted.includes(contentType)) throw new Error('Dieser Dateityp ist hier nicht vorgesehen.')
  if (!hasMatchingUploadContent(bytes, contentType)) throw new Error(contentType === 'application/xml' ? 'XML-Hülle nicht lesbar oder nicht zulässig. Unterstützt: UTF-8, erkanntes UTF-16, deklariertes ISO-8859-1 oder Windows-1252; keine DTD/Entity-Definitionen.' : 'Dateiinhalt und Dateityp passen nicht zusammen.')
  if (contentType === 'application/xml') return { contentType, format: 'XML', notice: 'XML-Hülle erkannt. Wohlgeformtheit, Rechnungsstandard und Rechenregeln sind noch nicht validiert.' }
  if (contentType === 'application/pdf') return { contentType, format: 'PDF', notice: 'PDF-Dateikopf erkannt. Eingebettete XML-Daten sind noch nicht geprüft.' }
  return { contentType, format: contentType.slice(6).toUpperCase(), notice: 'Bildsignatur erkannt. Der Beleginhalt ist noch nicht geprüft.' }
}

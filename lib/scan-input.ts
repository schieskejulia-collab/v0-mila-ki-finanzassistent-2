// These are preflight checks, not a file decoder or a conformance validator.
export const MAX_PDF_BYTES = 10 * 1024 * 1024
export const MAX_RECEIPT_BYTES = 4 * 1024 * 1024
const MAX_PDF_REQUEST_BYTES = MAX_PDF_BYTES + 64 * 1024
const MAX_RECEIPT_REQUEST_BYTES = Math.ceil(MAX_RECEIPT_BYTES / 3) * 4 + 1024

export class ScanInputError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

async function readBoundedBody(req: Request, limit: number): Promise<ArrayBuffer> {
  const size = req.headers.get('content-length')
  if (size !== null) {
    if (!/^\d+$/.test(size)) throw new ScanInputError('Ungültige Anfragegröße.')
    if (Number(size) > limit) throw new ScanInputError('Die Anfrage ist zu groß.', 413)
  }
  if (!req.body) throw new ScanInputError('Keine Daten erhalten.')

  // Check actual streamed bytes as well; Content-Length is not a trusted limit.
  const reader = req.body.getReader()
  let bytes = new Uint8Array(Math.min(64 * 1024, limit))
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const next = total + value.byteLength
      if (next > limit) {
        void reader.cancel().catch(() => {})
        throw new ScanInputError('Die Anfrage ist zu groß.', 413)
      }
      if (next > bytes.length) {
        const grown = new Uint8Array(Math.min(limit, Math.max(next, bytes.length * 2)))
        grown.set(bytes.subarray(0, total))
        bytes = grown
      }
      bytes.set(value, total)
      total = next
    }
  } finally {
    reader.releaseLock()
  }

  return bytes.slice(0, total).buffer
}

export async function readScanPdf(req: Request) {
  const contentType = req.headers.get('content-type') || ''
  if (!/^multipart\/form-data\s*;/i.test(contentType)) {
    throw new ScanInputError('Bitte eine PDF als Datei hochladen.', 415)
  }
  const bytes = await readBoundedBody(req, MAX_PDF_REQUEST_BYTES)
  let form: FormData
  try {
    form = await new Response(bytes, { headers: { 'Content-Type': contentType } }).formData()
  } catch {
    throw new ScanInputError('Ungültiger Datei-Upload.')
  }
  const items = form.getAll('file')
  const file = items[0]
  if (items.length !== 1 || !(file instanceof File)) throw new ScanInputError('Bitte genau eine PDF auswählen.')
  if (!file.size) throw new ScanInputError('Die PDF ist leer.')
  if (file.size > MAX_PDF_BYTES) throw new ScanInputError('Die PDF ist größer als 10 MB.', 413)
  const genericType = !file.type || file.type === 'application/octet-stream'
  if (file.type !== 'application/pdf' && !(genericType && /\.pdf$/i.test(file.name))) {
    throw new ScanInputError('Bitte eine PDF hochladen.', 415)
  }

  const arrayBuffer = await file.arrayBuffer()
  const header = new Uint8Array(arrayBuffer, 0, Math.min(5, arrayBuffer.byteLength))
  if (String.fromCharCode(...header) !== '%PDF-') {
    throw new ScanInputError('Der Dateiinhalt ist keine erkennbare PDF.', 415)
  }
  return { file, arrayBuffer }
}

function hasImageSignature(mime: string, bytes: Buffer) {
  if (mime === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
  if (mime === 'image/png') return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
  if (mime === 'image/webp') return bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
  return false
}

export async function readScanImage(req: Request): Promise<string> {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type') || '')) {
    throw new ScanInputError('Ungültiger Bild-Upload.', 415)
  }
  const bytes = await readBoundedBody(req, MAX_RECEIPT_REQUEST_BYTES)
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new ScanInputError('Ungültige Bilddaten.')
  }
  const value = body && typeof body === 'object' && 'imageBase64' in body ? body.imageBase64 : null
  if (typeof value !== 'string') throw new ScanInputError('Kein Belegbild erhalten.')
  // Only embedded raster bytes; never send arbitrary URLs or SVGs to the provider.
  const match = /^data:(image\/(?:jpeg|png|webp));base64,/.exec(value)
  if (!match) throw new ScanInputError('Bitte ein JPEG-, PNG- oder WebP-Bild verwenden.', 415)
  const encoded = value.slice(match[0].length)
  if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new ScanInputError('Ungültige Base64-Bilddaten.')
  }
  if (encoded.length > Math.ceil(MAX_RECEIPT_BYTES / 3) * 4) throw new ScanInputError('Das Belegbild ist zu groß.', 413)
  const decoded = Buffer.from(encoded, 'base64')
  if (decoded.length > MAX_RECEIPT_BYTES) throw new ScanInputError('Das Belegbild ist zu groß.', 413)
  if (decoded.toString('base64') !== encoded) throw new ScanInputError('Ungültige Base64-Bilddaten.')
  if (!hasImageSignature(match[1], decoded)) throw new ScanInputError('Der Bildinhalt passt nicht zum Dateityp.', 415)
  return value
}

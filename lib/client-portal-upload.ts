// Upload intake only: this is not XML schema or E-invoice validation.
const ALLOWED_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
const XML_TYPES = new Set(['application/xml', 'text/xml', '', 'application/octet-stream'])

export function clientUploadContentType(name: string, mime: string): string | null {
  const type = mime.trim().toLowerCase()
  if (/\.xml$/i.test(name)) return XML_TYPES.has(type) ? 'application/xml' : null
  return ALLOWED_TYPES.has(type) ? type : null
}

// Never parse or resolve XML entities in the upload gateway. Check only a
// conservative textual envelope and keep the original bytes intact.
// UTF-8 and BOM/signature-identified UTF-16 are supported.
export function hasSafeXmlEnvelope(bytes: Uint8Array): boolean {
  if (!bytes.length) return false
  let encoding = 'utf-8'
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && bytes[1] === 0x00)) {
    encoding = 'utf-16le'
  } else if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0x00 && bytes[1] === 0x3c)) {
    encoding = 'utf-16be'
  }

  try {
    let source = new TextDecoder(encoding, { fatal: true }).decode(bytes).trimStart()
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(source)) return false
    // Invoices do not require a DTD. External/internal entity definitions are
    // not admitted, and no XML processing happens at this stage.
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(source)) return false
    const xmlDeclaration = /^<\?xml\s+[^?]*\?>/i
    source = source.replace(xmlDeclaration, '').trimStart()
    // Skip initial comments without interpreting any processing instruction.
    while (source.startsWith('<!--')) {
      const end = source.indexOf('-->')
      if (end < 0) return false
      source = source.slice(end + 3).trimStart()
    }
    return /^<[\p{L}_][\p{L}\p{N}_.:-]*(?=[\s/>])/u.test(source)
  } catch {
    return false
  }
}


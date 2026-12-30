// Upload intake only: this is not XML schema or E-invoice validation.
const ALLOWED_EXTENSIONS = new Map([
  ['application/pdf', /\.pdf$/i],
  ['image/jpeg', /\.jpe?g$/i],
  ['image/png', /\.png$/i],
  ['image/webp', /\.webp$/i],
])
const XML_TYPES = new Set(['application/xml', 'text/xml', '', 'application/octet-stream'])

export function clientUploadContentType(name: string, mime: string): string | null {
  const type = mime.trim().toLowerCase()
  if (/\.xml$/i.test(name)) return XML_TYPES.has(type) ? 'application/xml' : null
  return ALLOWED_EXTENSIONS.get(type)?.test(name) ? type : null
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

// A content signature check is a preliminary rejection gate, not a parser,
// file-safety scanner or proof that the document is valid.
export function hasMatchingUploadContent(bytes: Uint8Array, contentType: string): boolean {
  const startsWith = (signature: number[], offset = 0) =>
    bytes.length >= offset + signature.length && signature.every((b, i) => bytes[offset + i] === b)

  switch (contentType) {
    case 'application/xml': return hasSafeXmlEnvelope(bytes)
    case 'application/pdf': return startsWith([0x25, 0x50, 0x44, 0x46, 0x2d])
    case 'image/png': return startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    case 'image/jpeg': return startsWith([0xff, 0xd8, 0xff])
    case 'image/webp':
      return startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)
    default: return false
  }
}

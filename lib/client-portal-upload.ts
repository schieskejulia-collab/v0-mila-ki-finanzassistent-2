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
const XML_DECLARATION_START = /^<\?xml(?=[ \t\r\n])/
const XML_DECLARATION = /^<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(?:"1\.[01]"|'1\.[01]')(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(["'])([A-Za-z][A-Za-z0-9._-]*)\1)?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(?:"(?:yes|no)"|'(?:yes|no)'))?[ \t\r\n]*\?>/
const XML_PI_TARGET = /^<\?([\p{L}_:][\p{L}\p{N}_.:-]*)(?=[ \t\r\n]|\?>)/u
const XML_DECLARATION_SCAN_LIMIT = 4096
const trimXmlSpace = (source: string) => source.replace(/^[ \t\r\n]+/, '')

function decodeLatin1(bytes: Uint8Array): string {
  // WHATWG TextDecoder('iso-8859-1') aliases Windows-1252; use the actual
  // ISO-8859-1 codepoints here so the byte interpretation is unambiguous.
  const chunks: string[] = []
  for (let i = 0; i < bytes.length; i += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)))
  }
  return chunks.join('')
}

// UTF-8, BOM/signature-identified UTF-16, and explicitly declared ISO-8859-1
// / Windows-1252 are supported. Unknown or contradictory encodings are denied.
export function hasSafeXmlEnvelope(bytes: Uint8Array): boolean {
  if (!bytes.length) return false
  let encoding = 'utf-8'
  const utf8Bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && bytes[1] === 0x00)) {
    encoding = 'utf-16le'
  } else if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0x00 && bytes[1] === 0x3c)) {
    encoding = 'utf-16be'
  }

  try {
    if (encoding === 'utf-8' && !utf8Bom) {
      // XML declarations use ASCII tokens. Check a bounded prefix before
      // decoding the document, never guess from arbitrary non-ASCII bytes.
      const prefix = trimXmlSpace(decodeLatin1(bytes.subarray(0, XML_DECLARATION_SCAN_LIMIT)))
      if (XML_DECLARATION_START.test(prefix)) {
        const declaration = XML_DECLARATION.exec(prefix)
        if (!declaration) return false
        const declaredEncoding = declaration[2]?.toLowerCase()
        if (declaredEncoding === 'iso-8859-1' || declaredEncoding === 'windows-1252') {
          encoding = declaredEncoding
        }
      }
    }

    let source = trimXmlSpace(encoding === 'iso-8859-1'
      ? decodeLatin1(bytes)
      : new TextDecoder(encoding, { fatal: true }).decode(bytes))
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(source)) return false
    // Invoices do not require a DTD. External/internal entity definitions are
    // not admitted, and no XML processing happens at this stage.
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(source)) return false

    if (XML_DECLARATION_START.test(source)) {
      const declaration = XML_DECLARATION.exec(source)
      if (!declaration) return false
      const declaredEncoding = declaration[2]?.toLowerCase()
      if (declaredEncoding && declaredEncoding !== encoding &&
          !(declaredEncoding === 'utf-16' && encoding.startsWith('utf-16'))) return false
      source = trimXmlSpace(source.slice(declaration[0].length))
    }

    // Skip comments and non-reserved processing instructions without ever
    // interpreting them or loading their referenced resources. A second XML
    // declaration, an unterminated PI or a malformed PI remains rejected.
    while (source.startsWith('<!--') || source.startsWith('<?')) {
      const isComment = source.startsWith('<!--')
      const target = isComment ? null : XML_PI_TARGET.exec(source)
      if (!isComment && (!target || target[1].toLowerCase() === 'xml')) return false
      const closer = isComment ? '-->' : '?>'
      const end = source.indexOf(closer, isComment ? 4 : target![0].length)
      if (end < 0) return false
      source = trimXmlSpace(source.slice(end + closer.length))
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

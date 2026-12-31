import test from 'node:test'
import assert from 'node:assert/strict'
import { clientUploadContentType, hasSafeXmlEnvelope } from '../lib/client-portal-upload.ts'

const xml = '<?xml version="1.0" encoding="UTF-8"?><Invoice xmlns="urn:example:invoice"><ID>TEST-1</ID></Invoice>'
const utf8 = (text) => new TextEncoder().encode(text)

test('browser XML MIME variants normalize to the existing storage allowlist', () => {
  for (const mime of ['application/xml', 'text/xml', '', 'application/octet-stream']) {
    assert.equal(clientUploadContentType('muster.XML', mime), 'application/xml')
  }
})

test('other previously supported types remain accepted', () => {
  for (const [name, mime] of [['a.pdf','application/pdf'],['a.jpg','image/jpeg'],['a.png','image/png'],['a.webp','image/webp']]) {
    assert.equal(clientUploadContentType(name, mime), mime)
  }
})

test('extension and explicit conflicting MIME are rejected', () => {
  assert.equal(clientUploadContentType('a.xml', 'application/pdf'), null)
  assert.equal(clientUploadContentType('a.pdf', 'text/xml'), null)
  assert.equal(clientUploadContentType('a.exe', 'application/octet-stream'), null)
  assert.equal(clientUploadContentType('a.xml', 'text/html'), null)
  assert.equal(clientUploadContentType('a.html', 'application/pdf'), null)
  assert.equal(clientUploadContentType('a.png', 'image/jpeg'), null)
  assert.equal(clientUploadContentType('a.JPEG', 'image/jpeg'), 'image/jpeg')
})

test('UTF-8 XML, BOM, leading comment and namespaced root are accepted', () => {
  for (const input of [xml, '\uFEFF'+xml, '<!-- Test --><ubl:Invoice xmlns:ubl="urn:example"/>', '<Invoice/>']) {
    assert.equal(hasSafeXmlEnvelope(utf8(input)), true)
  }
})

test('UTF-16LE and UTF-16BE XML are accepted', () => {
  const le = Buffer.concat([Buffer.from([0xff,0xfe]), Buffer.from('<Invoice/>','utf16le')])
  const be = Buffer.concat([Buffer.from([0xfe,0xff]), Buffer.from('<Invoice/>','utf16le').swap16()])
  assert.equal(hasSafeXmlEnvelope(le), true)
  assert.equal(hasSafeXmlEnvelope(be), true)
})

test('non-XML content, binary and empty content are rejected', () => {
  for (const input of ['%PDF-1.7', 'not xml', '  ', '<!-- incomplete', '<?xml version="1.0"?>']) {
    assert.equal(hasSafeXmlEnvelope(utf8(input)), false)
  }
  assert.equal(hasSafeXmlEnvelope(new Uint8Array([0x50,0x4b,0x03,0x04,0xff])), false)
  assert.equal(hasSafeXmlEnvelope(new Uint8Array()), false)
})

test('DTD and entity definitions are rejected without parsing', () => {
  assert.equal(hasSafeXmlEnvelope(utf8('<!DOCTYPE Invoice SYSTEM "https://example.invalid/a.dtd"><Invoice/>')), false)
  assert.equal(hasSafeXmlEnvelope(utf8('<!DOCTYPE Invoice [<!ENTITY x "x">]><Invoice>&x;</Invoice>')), false)
})

test('preflight does not certify well-formedness or invoice compliance', () => {
  assert.equal(hasSafeXmlEnvelope(utf8('<Invoice>')), true)
})


test('file content signatures match only the declared format', async () => {
  const {hasMatchingUploadContent} = await import('../lib/client-portal-upload.ts')
  const signatures = [
    ['application/pdf', utf8('%PDF-1.7')],
    ['image/jpeg', Uint8Array.from([0xff,0xd8,0xff])],
    ['image/png', Uint8Array.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])],
    ['image/webp', utf8('RIFF0000WEBP')],
    ['application/xml', utf8(xml)],
  ]
  for (const [type, bytes] of signatures) {
    for (const [other] of signatures) assert.equal(hasMatchingUploadContent(bytes,other),type===other)
    assert.equal(hasMatchingUploadContent(new Uint8Array(),type),false)
  }
})

test('declared legacy German XML encodings accept real non-ASCII bytes, not a UTF-8 guess', () => {
  const latin1 = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><Invoice><Name>Müller &amp; Söhne</Name></Invoice>', 'latin1')
  const cp1252 = Buffer.concat([Buffer.from("<?xml version='1.0' encoding='windows-1252' standalone='yes'?><Invoice><Text>Preis: 25 ", 'ascii'), Buffer.from([0x80]), Buffer.from('</Text></Invoice>')])
  for (const original of [latin1, cp1252]) {
    const before = Buffer.from(original)
    assert.equal(hasSafeXmlEnvelope(original), true)
    assert.deepEqual(original, before)
  }
  assert.equal(hasSafeXmlEnvelope(Buffer.from('<Invoice>Müller</Invoice>', 'latin1')), false)
})

test('unsupported, contradictory or malformed XML encoding declarations fail closed', () => {
  const le = s => Buffer.concat([Buffer.from([0xff,0xfe]), Buffer.from(s,'utf16le')])
  const be = s => Buffer.concat([Buffer.from([0xfe,0xff]), Buffer.from(s,'utf16le').swap16()])
  for (const input of [
    utf8('<?xml version="1.0" encoding="UTF-32"?><Invoice/>'),
    utf8('<?xml version="1.0" encoding="utf-16"?><Invoice/>'),
    utf8('\uFEFF<?xml version="1.0" encoding="ISO-8859-1"?><Invoice/>'),
    le('<?xml version="1.0" encoding="UTF-16BE"?><Invoice/>'),
    be('<?xml version="1.0" encoding="UTF-8"?><Invoice/>'),
    utf8('<?xml version="1.0" encoding="UTF-8" encoding="windows-1252"?><Invoice/>'),
    utf8('<?xml version="1.0" encoding="UTF-8\'?><Invoice/>'),
    utf8('<?xml version="1.0" ' + ' '.repeat(4100) + 'encoding="ISO-8859-1"?><Invoice/>'),
  ]) assert.equal(hasSafeXmlEnvelope(input), false)
  assert.equal(hasSafeXmlEnvelope(le('<?xml version="1.0" encoding="UTF-16"?><Invoice/>')),true)
  assert.equal(hasSafeXmlEnvelope(be('<?xml version="1.0" encoding="UTF-16BE"?><Invoice/>')),true)
})

test('valid processing instructions and comments are skipped without interpretation', () => {
  for (const input of [
    '<?xml version="1.0"?><?xml-stylesheet type="text/xsl" href="https://example.invalid/invoice.xsl"?><Invoice/>',
    '<!-- before --><?test?> <!-- after --> <?other instructions?> <ubl:Invoice/>',
    "<?xml version='1.0' encoding='UTF-8' standalone='no'?>\r\n<?custom x?>\n<Invoice/>",
  ]) assert.equal(hasSafeXmlEnvelope(utf8(input)),true)
})

test('processing instructions never bypass DTD, entity or declaration restrictions', () => {
  for (const input of [
    '<?test ?> <!DOCTYPE Invoice SYSTEM "https://example.invalid/dtd"><Invoice/>',
    '<?test ?> <!ENTITY x SYSTEM "file:///synthetic.txt"><Invoice/>',
    '<?xml version="1.0"?><?xml version="1.0"?><Invoice/>',
    '<?XML version="1.0"?><Invoice/>',
    '<?test no end <Invoice/>',
    '<??><Invoice/>',
    '<?123 invalid?><Invoice/>',
    '<?test?><!DOCTYPE Invoice><Invoice/>',
  ]) assert.equal(hasSafeXmlEnvelope(utf8(input)),false)
  for (const encoding of ['ISO-8859-1','windows-1252']) {
    const latin1 = Buffer.from(`<?xml version="1.0" encoding="${encoding}"?><?custom?><!DOCTYPE Invoice [<!ENTITY x "ü">]><Invoice>&x;</Invoice>`, 'latin1')
    assert.equal(hasSafeXmlEnvelope(latin1),false)
  }
})

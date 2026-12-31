import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { clientUploadContentType, hasMatchingUploadContent } from '../lib/client-portal-upload.ts'

const source = path => readFile(new URL(path, import.meta.url), 'utf8')
const checkSource = stripTypeScriptTypes((await source('../lib/finance-file-check.ts')).replace(/^import .*\n/gm,'').replace(/^export /gm,''))
const {inspectFinanceFile,MAX_FINANCE_FILE_BYTES} = new Function('clientUploadContentType','hasMatchingUploadContent',checkSource+'\nreturn {inspectFinanceFile,MAX_FINANCE_FILE_BYTES}')(clientUploadContentType,hasMatchingUploadContent)
const bytes = s => new TextEncoder().encode(s)

test('invoice accepts XML envelope and PDF header but never claims validation', () => {
  const xml = inspectFinanceFile('invoice','invoice.xml','text/xml',bytes('<Invoice />'))
  assert.equal(xml.contentType,'application/xml')
  assert.match(xml.notice,/noch nicht validiert/)
  assert.match(inspectFinanceFile('invoice','invoice.pdf','',bytes('%PDF-1.7')).notice,/noch nicht geprüft/)
})
test('receipt permits image signature, invoice does not', () => {
  const jpeg = Uint8Array.of(255,216,255,1)
  assert.equal(inspectFinanceFile('receipt','receipt.jpeg','image/jpeg',jpeg).format,'JPEG')
  assert.throws(()=>inspectFinanceFile('invoice','receipt.jpeg','image/jpeg',jpeg))
  assert.throws(()=>inspectFinanceFile('receipt','invoice.xml','text/xml',bytes('<Invoice/>')))
})
test('rejects empty, large, mismatching and DTD documents', () => {
  assert.throws(()=>inspectFinanceFile('invoice','x.xml','text/xml',bytes('')))
  assert.throws(()=>inspectFinanceFile('invoice','x.xml','text/xml',new Uint8Array(MAX_FINANCE_FILE_BYTES+1)))
  assert.throws(()=>inspectFinanceFile('invoice','x.pdf','image/jpeg',bytes('%PDF-1.7')))
  assert.throws(()=>inspectFinanceFile('invoice','x.pdf','application/pdf',bytes('not pdf')))
  assert.throws(()=>inspectFinanceFile('invoice','x.xml','text/xml',bytes('<!DOCTYPE Invoice><Invoice/>')))
})
test('product homepage and navigation do not link archived VA or coach screens', async () => {
  for (const path of ['../app/sicher/page.tsx','../components/bottom-nav.tsx']) {
    const s = await source(path)
    for (const route of ['/e-rechnung','/belege','/chat','/profil']) assert.ok(s.includes(route))
    for (const route of ['/mandanten','/eingang','/jetzt','/uebergaben','/rueckfragen','/aufmass','/buchungen','/dokumente','/crm','/fahrtenbuch']) assert.ok(!s.includes(route))
  }
})
test('no legacy providers mounted globally; old pages not rendered, session gates active pages', async () => {
  const layout = await source('../app/layout.tsx')
  for (const forbidden of ['WorkspaceProviders','ClientSwitcher','NotificationBell','FinanceProvider']) assert.ok(!layout.includes(forbidden))
  assert.match(layout,/<FinanceAccess>/)
  const gate = await source('../components/finance-access.tsx')
  assert.match(gate,/onAuthStateChange/)
  assert.match(gate,/key=\{account.id\}/)
  assert.match(gate,/router.replace\('\/login'\)/)
  assert.match(gate,/return <RedirectToFinance \/>/)
  const login = await source('../app/login/page.tsx')
  assert.match(login,/window.location.assign\('\/sicher'\)/)
  assert.ok(!login.includes('.from('))
})
test('legacy UI redirects do not stand in for API authorization',async () => {
  const proxy = await source('../proxy.ts')
  assert.match(proxy,/\/mandanten\/:path\*/)
  assert.match(proxy,/\/aufmass\/:path\*/)
  assert.match(proxy,/\/buchungen\/:path\*/)
  assert.ok(!proxy.includes("'/api/"))
  const s = await source('../components/finance-document-check.tsx')
  assert.match(s,/Authorization/)
  assert.match(s,/session.user.id !== account.id/)
  assert.match(s,/crypto.subtle.digest\('SHA-256'/)
  assert.ok(!s.includes('supabase.from('))
})

test('standalone finance preflight shares safe legacy-encoding and PI intake, not validator claims', () => {
  const original=Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><?test?><Invoice><Name>Müller</Name></Invoice>', 'latin1')
  assert.match(inspectFinanceFile('invoice','invoice.xml','',original).notice,/noch nicht validiert/)
  assert.throws(()=>inspectFinanceFile('invoice','invoice.xml','',bytes('<?xml version="1.0" encoding="UTF-32"?><Invoice/>')),/ISO-8859-1/)
})

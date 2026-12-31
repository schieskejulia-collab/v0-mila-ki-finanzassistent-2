import { requireSupabaseUser } from '@/lib/supabase-server'
import { hasMatchingUploadContent } from '@/lib/client-portal-upload'
import { makeStandaloneInvoiceHandler } from '@/lib/petraplan/standalone-check.mjs'
import { inspectRemoteInvoice, remoteConfig } from '@/lib/petraplan/remote-worker-client.mjs'
import { isPilotFixtureHash } from '@/lib/petraplan/pilot-fixtures.mjs'
import { sha256 } from '@/lib/petraplan/petraplan-local-runner.mjs'
import { MAX_REMOTE_BYTES } from '@/lib/petraplan/remote-protocol.mjs'

export const runtime = 'nodejs'
// Disabled by default; fixture-only on the exact approved deploy preview, pilot in production only.
// A single pilot account; never forward Supabase credentials to the worker.
const handler = makeStandaloneInvoiceHandler({
  mode: 'remote', maxInputBytes: MAX_REMOTE_BYTES,
  enabled: (req: Request) => {
    const cfg = remoteConfig(process.env)
    return !!cfg && new URL(req.url).origin === cfg.origin && req.headers.get('origin') === cfg.origin
  },
  authenticate: async (req: Request) => {
    const cfg = remoteConfig(process.env)
    const auth = await requireSupabaseUser(req)
    return cfg && auth.user?.id === cfg.pilot ? auth : { user: null, error: 'PILOT_NOT_AUTHORIZED' }
  },
  checkContent: (bytes: Uint8Array, mime: string) => {
    const cfg = remoteConfig(process.env)
    return !!cfg && hasMatchingUploadContent(bytes, mime) && (!cfg.fixtureOnly || isPilotFixtureHash(sha256(bytes)))
  },
  inspect: (bytes: Uint8Array) => inspectRemoteInvoice(bytes, remoteConfig(process.env)),
})
export async function POST(req: Request) { return handler(req) }

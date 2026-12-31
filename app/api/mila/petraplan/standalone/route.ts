import { requireSupabaseUser } from '@/lib/supabase-server'
import { hasMatchingUploadContent } from '@/lib/client-portal-upload'
import { inspectLocalInvoice } from '@/lib/petraplan/petraplan-local-runner.mjs'
import { isStandaloneLocalEnabled, makeStandaloneInvoiceHandler } from '@/lib/petraplan/standalone-check.mjs'

export const runtime = 'nodejs'

// Local synthetic pilot only. Never enable the Python worker on a Netlify/Vercel
// production or preview function. No public worker URL or unsandboxed fallback.
const handler = makeStandaloneInvoiceHandler({
  enabled: (req: Request) => isStandaloneLocalEnabled(process.env, req.url),
  authenticate: requireSupabaseUser,
  checkContent: hasMatchingUploadContent,
  inspect: (bytes: Uint8Array) => inspectLocalInvoice(bytes, {
    engineRoot: process.env.MILA_PETRAPLAN_ENGINE_ROOT,
    resources: process.env.MILA_PETRAPLAN_RESOURCES,
    python: '/usr/bin/python3',
    workerGuard: process.env.MILA_PETRAPLAN_WORKER_GUARD,
    verapdfJar: process.env.MILA_PETRAPLAN_VERAPDF_JAR,
    requireWorkerGuard: true,
    requireRamWorkspace: true,
  }),
})

export async function POST(req: Request) {
  return handler(req)
}

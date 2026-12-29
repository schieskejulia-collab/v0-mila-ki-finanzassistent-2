import { requirePetraPlanUser, getPetraPlanAdmin } from '@/lib/petraplan-supabase-server'
import { inspectLocalInvoice } from '@/lib/mila-core/petraplan-local-runner.mjs'
import { makePetraPlanPreviewHandler } from '@/lib/mila-core/petraplan-preview.mjs'
import { isLegacyPreviewEnabled } from '@/lib/mila-core/petraplan-flags.mjs'

export const runtime = 'nodejs'

export const POST = makePetraPlanPreviewHandler({
  // Development-only opt-in. Never run on a Vercel deployment or production.
  enabled: isLegacyPreviewEnabled,
  authenticate: requirePetraPlanUser,
  // This admin access is READ ONLY and is reached only after all RLS-scoped,
  // authenticated record queries and the storage path checks succeed.
  downloadObject: async (path: string) => {
    const { data, error } = await getPetraPlanAdmin().storage.from('client-uploads').download(path)
    if (error) return null
    return data
  },
  inspect: (bytes: Uint8Array) => inspectLocalInvoice(bytes, {
    engineRoot: process.env.MILA_PETRAPLAN_ENGINE_ROOT,
    resources: process.env.MILA_PETRAPLAN_RESOURCES,
    python: process.env.MILA_PETRAPLAN_PYTHON,
    verapdfJar: process.env.MILA_PETRAPLAN_VERAPDF_JAR,
    workerGuard: process.env.MILA_PETRAPLAN_WORKER_GUARD,
    requireWorkerGuard: true,
    requireRamWorkspace: true,
  }),
})

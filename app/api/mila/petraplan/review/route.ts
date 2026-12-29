import { requirePetraPlanUser, getPetraPlanAdmin } from '@/lib/petraplan-supabase-server'
import { localControlFromEnv } from '@/lib/mila-core/petraplan-control.mjs'
import { recoverableLocalBusinessFromEnv } from '@/lib/mila-core/petraplan-business-store.mjs'
import { inspectLocalInvoice } from '@/lib/mila-core/petraplan-local-runner.mjs'
import { isLocalReviewEnabled, recoverableLocalLedgerFromEnv, makePetraPlanReviewHandler } from '@/lib/mila-core/petraplan-review.mjs'

export const runtime = 'nodejs'

export const POST = makePetraPlanReviewHandler({
  enabled: isLocalReviewEnabled,
  authenticate: requirePetraPlanUser,
  ledger: recoverableLocalLedgerFromEnv,
  business: recoverableLocalBusinessFromEnv,
  origin: localControlFromEnv,
  requireOrigin: true,
  downloadObject: async (path: string) => {
    const { data, error } = await getPetraPlanAdmin().storage.from('client-uploads').download(path)
    return error ? null : data
  },
  inspect: (bytes: Uint8Array) => inspectLocalInvoice(bytes, {
    engineRoot: process.env.MILA_PETRAPLAN_ENGINE_ROOT,
    resources: process.env.MILA_PETRAPLAN_RESOURCES,
    python: process.env.MILA_PETRAPLAN_PYTHON,
    verapdfJar: process.env.MILA_PETRAPLAN_VERAPDF_JAR,
    workerGuard: process.env.MILA_PETRAPLAN_WORKER_GUARD,
    requireWorkerGuard: true,
    requireRamWorkspace: true,
    captureEvidence: true,
  }),
})

import { requirePetraPlanUser, getPetraPlanAdmin } from '@/lib/petraplan-supabase-server'
import { makePetraPlanUploadHandler } from '@/lib/mila-core/petraplan-upload.mjs'
import { isLocalReviewEnabled } from '@/lib/mila-core/petraplan-flags.mjs'

export const runtime = 'nodejs'
export const POST = makePetraPlanUploadHandler({
  enabled: isLocalReviewEnabled,
  authenticate: requirePetraPlanUser,
  putOriginal: async (path: string, bytes: Uint8Array, contentType: string) => {
    const { error } = await getPetraPlanAdmin().storage.from('client-uploads').upload(path, bytes, {
      contentType, upsert: false, cacheControl: '0',
    })
    return !error
  },
})

import { notFound } from 'next/navigation'
import { isLocalReviewEnabled } from '@/lib/mila-core/petraplan-flags.mjs'
import PilotClient from './pilot-client'

export const dynamic = 'force-dynamic'

export default function ERechnungenPage() {
  if (!isLocalReviewEnabled()) notFound()
  return <PilotClient />
}

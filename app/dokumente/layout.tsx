import Link from 'next/link'
import { isLocalReviewEnabled } from '@/lib/mila-core/petraplan-flags.mjs'

export const dynamic = 'force-dynamic'

export default function DokumenteLayout({ children }: { children: React.ReactNode }) {
  return <>{isLocalReviewEnabled() && <div className="mx-auto max-w-[1220px] px-4 pt-4 sm:px-6"><Link href="/e-rechnungen" className="inline-flex rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-900">E-Rechnungen prüfen</Link></div>}{children}</>
}

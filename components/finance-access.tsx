'use client'

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'

export const FINANCE_PRODUCT_PATHS = ['/sicher', '/e-rechnung', '/belege', '/chat', '/profil'] as const
const PUBLIC_PATHS = new Set(['/', '/login', '/impressum', '/datenschutz', '/datenschutz-sicherheit', '/agb', '/widerruf', '/kontakt'])

export function isFinanceProductPath(path: string) {
  return FINANCE_PRODUCT_PATHS.some(route => path === route || path.startsWith(route + '/'))
}

type Account = { id: string; email: string }
const AccountContext = createContext<Account | null>(null)

export function useFinanceAccount() {
  const account = useContext(AccountContext)
  if (!account) throw new Error('Anmeldung erforderlich.')
  return account
}

export function FinanceAccess({ children }: { children: ReactNode }) {
  const path = usePathname()
  if (isFinanceProductPath(path)) return <SignedInFinance>{children}</SignedInFinance>
  if (PUBLIC_PATHS.has(path)) return <>{children}</>
  return <RedirectToFinance />
}

// Do not mount archived pages even during client rendering or prerendering.
function RedirectToFinance() {
  const router = useRouter()
  useEffect(() => { router.replace('/sicher') }, [router])
  return <main className="p-6 text-center text-sm text-slate-500">Mila wird geöffnet …</main>
}

function SignedInFinance({ children }: { children: ReactNode }) {
  const router = useRouter()
  const [account, setAccount] = useState<Account | null>(null)
  useEffect(() => {
    let mounted = true
    let receivedAuthEvent = false
    function apply(user: { id: string; email?: string } | null) {
      if (!mounted) return
      setAccount(user ? { id: user.id, email: user.email || '' } : null)
      if (!user) router.replace('/login')
    }
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      receivedAuthEvent = true
      apply(session?.user || null)
    })
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!receivedAuthEvent) apply(error ? null : data.session?.user || null)
    }).catch(() => { if (!receivedAuthEvent) apply(null) })
    return () => { mounted = false; subscription.unsubscribe() }
  }, [router])
  if (!account) return <main className="flex min-h-[65dvh] items-center justify-center p-6 text-center text-sm text-slate-500">Sitzung wird geprüft …</main>
  // Local document drafts and conversations cannot survive an account change.
  return <AccountContext.Provider key={account.id} value={account}>{children}</AccountContext.Provider>
}

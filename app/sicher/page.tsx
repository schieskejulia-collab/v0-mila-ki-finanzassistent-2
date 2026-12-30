import Link from 'next/link'
import { ArrowRight, FileCheck, FileText, MessageCircle, UserRound } from 'lucide-react'

const tasks = [
  { href: '/e-rechnung', icon: FileCheck, title: 'E-Rechnung prüfen', text: 'XML oder PDF auswählen und die Datei vorprüfen.' },
  { href: '/belege', icon: FileText, title: 'Beleg prüfen', text: 'Belegbild oder PDF erfassen und Angaben auslesen.' },
  { href: '/chat', icon: MessageCircle, title: 'Finanzassistent', text: 'Fragen zu Rechnungen, Belegen und fehlenden Angaben.' },
  { href: '/profil', icon: UserRound, title: 'Konto & Datenschutz', text: 'Dein Login, Datenschutz und Abmeldung.' },
]

export default function FinanceStart() {
  return (
    <main className="mx-auto min-h-screen w-full max-w-3xl px-5 pb-24 pt-7 sm:px-7">
      <header className="mb-8">
        <p className="text-sm font-bold text-violet-600">Mila</p>
        <h1 className="mt-1 text-3xl font-black tracking-tight text-slate-950">Finanzassistent</h1>
        <p className="mt-2 text-sm leading-6 text-slate-500">Rechnungen und Belege verstehen. Abweichungen erkennen.</p>
      </header>
      <section aria-label="Finanzwerkzeuge" className="grid gap-3 sm:grid-cols-2">
        {tasks.map(({ href, icon: Icon, title, text }) => (
          <Link href={href} key={href} className="group flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-violet-300 active:scale-[.99]">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-700"><Icon className="h-5 w-5" /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold text-slate-950">{title}</span>
              <span className="mt-1 block text-xs leading-5 text-slate-500">{text}</span>
            </span>
            <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" />
          </Link>
        ))}
      </section>
      <p className="mt-6 text-xs leading-5 text-slate-500">Dateivorprüfung und KI-Auslesen sind keine abschließende E-Rechnungsvalidierung. Keine automatische Buchung oder Zahlung.</p>
    </main>
  )
}

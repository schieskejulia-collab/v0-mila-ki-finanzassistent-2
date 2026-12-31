import { FinanceDocumentCheck } from '@/components/finance-document-check'
import { remoteConfig } from '@/lib/petraplan/remote-worker-client.mjs'

export const dynamic = 'force-dynamic'
export default function InvoicePage() { return <FinanceDocumentCheck mode="invoice" remoteAvailable={!!remoteConfig(process.env)} remoteFixtureOnly={remoteConfig(process.env)?.fixtureOnly === true} /> }

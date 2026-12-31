import { NextResponse, type NextRequest } from 'next/server'

// Product-surface separation only, not an authorization boundary.
// Old VA and personal-coach source files remain in the repository.
// API authentication and storage controls are independent of this redirect.
export function proxy(request: NextRequest) {
  return NextResponse.redirect(new URL('/sicher', request.url))
}

export const config = {
  matcher: [
    '/mandanten/:path*', '/mandant-upload/:path*', '/eingang/:path*',
    '/jetzt/:path*', '/rueckfragen/:path*', '/uebergaben/:path*',
    '/aufmass/:path*', '/crm/:path*', '/business/:path*', '/fahrtenbuch/:path*',
    '/mila-core/:path*', '/arbeitsmodus/:path*', '/benachrichtigungen/:path*',
    '/buchungen/:path*', '/neue-buchungen/:path*', '/dokumente/:path*',
    '/rechnungen/:path*', '/verpflichtungen/:path*', '/ziele/:path*',
    '/premium/:path*', '/wissen/:path*', '/suche/:path*', '/demo/:path*',
    '/angebot/:path*', '/akquise/:path*',
  ],
}

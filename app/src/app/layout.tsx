import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import type { ReactNode } from 'react'

export async function generateMetadata(): Promise<Metadata> {
  const h = await headers()
  const host = h.get('x-forwarded-host') ?? h.get('host')
  const proto = host?.startsWith('localhost') || host?.startsWith('127.0.0.1') ? 'http' : h.get('x-forwarded-proto') ?? 'https'
  const metadataBase = new URL(host ? `${proto}://${host}` : 'http://localhost:3000')
  return {
    metadataBase,
    title: 'INSPIRE Academy · Quizzes',
    description: 'Quizzes and mock tests for Arabic literature exam preparation.',
    applicationName: 'INSPIRE Academy',
    icons: { icon: '/static/favicon-64.png', apple: '/static/apple-touch-icon.png' },
    manifest: '/static/site.webmanifest',
    openGraph: {
      type: 'website',
      title: 'INSPIRE Academy · Quizzes',
      description: 'Quizzes and mock tests for Arabic literature exam preparation.',
      images: ['/static/og.png']
    },
    twitter: { card: 'summary_large_image' }
  }
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0b1220'
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}

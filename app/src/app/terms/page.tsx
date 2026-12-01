import type { Metadata } from 'next'
import { getCloudflareEnv } from '@/server/env'
import { LegalPage, TERMS_BODY, operatorOf } from '@/server/legal'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const env = await getCloudflareEnv()
  return { title: `Terms of Service · ${operatorOf(env)}` }
}

export default async function TermsPage() {
  const env = await getCloudflareEnv()
  return <LegalPage body={TERMS_BODY} env={env} />
}

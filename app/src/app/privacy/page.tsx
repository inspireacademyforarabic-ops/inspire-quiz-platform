import type { Metadata } from 'next'
import { getCloudflareEnv } from '@/server/env'
import { LegalPage, PRIVACY_BODY, operatorOf } from '@/server/legal'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const env = await getCloudflareEnv()
  return { title: `Privacy Policy · ${operatorOf(env)}` }
}

export default async function PrivacyPage() {
  const env = await getCloudflareEnv()
  return <LegalPage body={PRIVACY_BODY} env={env} />
}

import { getCloudflareContext } from '@opennextjs/cloudflare'
import type { Bindings } from '../types'

/** Cloudflare bindings (D1, secrets) for a request. Works in `next dev` and on Workers. */
export async function getCloudflareEnv(): Promise<Bindings> {
  const { env } = await getCloudflareContext({ async: true })
  return env as unknown as Bindings
}

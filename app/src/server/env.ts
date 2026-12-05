import { getCloudflareContext } from '@opennextjs/cloudflare'
import type { Bindings } from '../types'
import { nodeBindings } from './node-db'

/** Cloudflare D1 when present, otherwise the built-in SQLite database. */
export async function getCloudflareEnv(): Promise<Bindings> {
  try {
    const { env } = await getCloudflareContext({ async: true })
    const bindings = env as unknown as Bindings
    if (bindings?.DB) return bindings
  } catch {
    // Vercel and local Node have no Cloudflare binding.
  }
  return nodeBindings()
}

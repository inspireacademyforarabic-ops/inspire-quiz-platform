import { getCloudflareContext } from '@opennextjs/cloudflare'
import type { Bindings } from '../types'
import { nodeBindings } from './node-db'

/** Cloudflare D1 when it is really there, otherwise the built-in SQLite database. */
export async function getCloudflareEnv(): Promise<Bindings> {
  // Vercel sets VERCEL=1 and has no D1 binding. Do not touch the Cloudflare
  // dev shim there — it can report an empty database and break sign-in.
  if (process.env.VERCEL) return nodeBindings()
  try {
    const { env } = await getCloudflareContext({ async: true })
    const bindings = env as unknown as Bindings
    if (bindings?.DB) return bindings
  } catch {
    // Local Node has no Cloudflare binding.
  }
  return nodeBindings()
}
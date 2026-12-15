import type { NextConfig } from 'next'
import { initOpenNextCloudflareForDev } from '@opennextjs/cloudflare'

// Makes D1 and other bindings from wrangler.jsonc available during `next dev`.
// Skip it while building: the Workers runtime is not available on Vercel.
if (process.env.npm_lifecycle_event === 'dev') {
  try { initOpenNextCloudflareForDev() } catch { /* not a Cloudflare dev session */ }
}

const nextConfig: NextConfig = {
  output: 'standalone',
  // Ship the SQL migrations inside the API and legal-page functions.
  outputFileTracingIncludes: {
    '/api/**/*': ['./migrations/**/*'],
    '/privacy': ['./migrations/**/*'],
    '/terms': ['./migrations/**/*'],
  },
}

export default nextConfig

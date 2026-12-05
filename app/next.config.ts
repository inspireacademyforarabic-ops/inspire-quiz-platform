import type { NextConfig } from 'next'
import { initOpenNextCloudflareForDev } from '@opennextjs/cloudflare'

// Makes D1 and other bindings from wrangler.jsonc available during `next dev`.
try { initOpenNextCloudflareForDev() } catch { /* not a Cloudflare dev session */ }

const nextConfig: NextConfig = {
  // The app is deployed as a Cloudflare Worker through OpenNext, and on Vercel.
  output: 'standalone',
  outputFileTracingIncludes: {
    '/api/**/*': ['./migrations/**/*'],
    '/**': ['./migrations/**/*'],
  },
}

export default nextConfig

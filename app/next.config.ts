import type { NextConfig } from 'next'
import { initOpenNextCloudflareForDev } from '@opennextjs/cloudflare'

// Makes D1 and other bindings from wrangler.jsonc available during `next dev`.
initOpenNextCloudflareForDev()

const nextConfig: NextConfig = {
  // The app is deployed as a Cloudflare Worker through OpenNext.
  output: 'standalone'
}

export default nextConfig

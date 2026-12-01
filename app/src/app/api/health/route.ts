import { createRoutes, json, type Route } from '@/server/http'

export const dynamic = 'force-dynamic'

const routes: Route[] = [
  {
    method: 'GET',
    path: '/',
    handler: () => json({ ok: true, at: new Date().toISOString() }) // for uptime checks
  }
]

export const GET = createRoutes(routes)

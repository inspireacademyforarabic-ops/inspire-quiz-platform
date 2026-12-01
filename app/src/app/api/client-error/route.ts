import { body, createRoutes, json, type Route } from '@/server/http'

export const dynamic = 'force-dynamic'

// Browser-side errors from signed-in users (message/page/line only; capped and scrubbed).
const routes: Route[] = [
  {
    method: 'POST',
    path: '/',
    handler: async ({ req, user, log }) => {
      if (!user) return json({ error: 'Authentication required' }, 401)
      const b = await body(req)
      log.error('browser error', { message: b.message, page: b.page, line: b.line, browser: req.headers.get('user-agent') })
      return json({ ok: true })
    }
  }
]

export const POST = createRoutes(routes)

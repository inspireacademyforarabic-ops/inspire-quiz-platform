import { NextResponse, type NextRequest } from 'next/server'
import { getCloudflareContext } from '@opennextjs/cloudflare'
import { getCloudflareEnv } from './env'
import * as Sentry from '@sentry/cloudflare'
import { wrapRequestHandler } from '@sentry/cloudflare'
import type { Bindings, D1Database, Role, User } from '../types'
import { getUserFromRequest } from '../lib/auth'
import { emit, lg, sentryOptions } from '../lib/log'
import { seed } from './seed'

export type Ctx = {
  req: NextRequest
  env: Bindings
  db: D1Database
  url: URL
  requestId: string
  user: User | null
  log: ReturnType<typeof lg>
}

export type RouteParams = Record<string, string>
export type RouteHandler = (ctx: Ctx, params: RouteParams) => Promise<Response> | Response
export type Route = { method: string; path: string; roles?: Role[]; handler: RouteHandler }

export const json = (data: unknown, status = 200) => NextResponse.json(data, { status })

export async function body(req: Request): Promise<any> {
  return req.json().catch(() => ({}))
}

/** Wildcard route segment from a `[...path]` handler (empty for plain routes). */
const segmentsOf = async (context?: RouteContext) => (await context?.params)?.path ?? []

function matchPath(pattern: string, parts: string[]): RouteParams | null {
  const want = pattern.split('/').filter(Boolean)
  if (want.length !== parts.length) return null
  const params: RouteParams = {}
  for (let i = 0; i < want.length; i++) {
    const segment = want[i]
    if (segment.startsWith(':')) params[segment.slice(1)] = parts[i]
    else if (segment !== parts[i]) return null
  }
  return params
}

export type RouteContext = { params: Promise<{ path?: string[] }> }

/**
 * Builds a Next.js route handler (GET/POST/...) from a small route table.
 * Every API request gets a requestId, the demo seed, the signed-in user,
 * role checks, structured access logs and Sentry error reporting.
 */
export function createRoutes(routes: Route[]) {
  return async (req: NextRequest, context?: RouteContext): Promise<Response> => {
    const requestId = req.headers.get('x-request-id') || crypto.randomUUID()
    const startedAt = Date.now()
    const url = new URL(req.url)
    let status = 500
    let user: User | null = null
    let userId: number | undefined

    let cfCtx: unknown
    try {
      cfCtx = (await getCloudflareContext({ async: true })).ctx
    } catch {
      cfCtx = undefined
    }
    const bindings = await getCloudflareEnv()
    const db = bindings.DB
    const options = sentryOptions(bindings.SENTRY_DSN)

    const dispatch = async (): Promise<Response> => {
      try {
        await seed(db, bindings, url.hostname)
        user = await getUserFromRequest(db, req)
        userId = user?.id
        const ctx: Ctx = { req, env: bindings, db, url, requestId, user, log: lg({ requestId, userId }) }

        const parts = await segmentsOf(context)
        let found: { route: Route; params: RouteParams } | null = null
        for (const route of routes) {
          if (route.method !== req.method) continue
          const params = matchPath(route.path, parts)
          if (params) { found = { route, params }; break }
        }
        if (!found) return json({ error: 'Not found' }, 404)

        const { route, params } = found
        if (route.roles && (!user || !route.roles.includes(user.role))) {
          return user
            ? json({ error: 'You do not have permission to do that', code: 'forbidden' }, 403)
            : json({ error: 'Authentication required', code: 'unauthenticated' }, 401)
        }

        const res = await route.handler(ctx, params)
        res.headers.set('x-request-id', requestId)
        return res
      } catch (err: any) {
        emit('error', 'unhandled error', { requestId, userId, method: req.method, path: url.pathname, error: err?.message })
        try {
          Sentry.withScope((scope) => {
            scope.setTag('requestId', requestId)
            if (user) scope.setUser({ id: String(user.id) })
            Sentry.captureException(err)
          })
        } catch { /* reporting must never break the response */ }
        const message = `Something went wrong on our side. If you contact us, quote this code: ${requestId}`
        return json({ error: message, requestId }, 500)
      }
    }

    try {
      // With no SENTRY_DSN the Sentry wrapper is skipped entirely.
      const res = options
        ? await wrapRequestHandler(
            { options, request: req as any, context: cfCtx as any, captureErrors: false } as any,
            dispatch
          )
        : await dispatch()
      status = res.status
      return res
    } finally {
      if (url.pathname.startsWith('/api/')) {
        const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info'
        emit(level, `${req.method} ${url.pathname} ${status}`, { requestId, userId, status, ms: Date.now() - startedAt })
      }
    }
  }
}

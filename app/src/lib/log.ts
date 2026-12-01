import * as Sentry from '@sentry/cloudflare'

// Keys whose values must never reach a log line (LOGS Kit, camera 5).
const SECRET_KEY = /pass(word)?|token|secret|authorization|cookie|api[-_]?key|otp|card|cvv|aadhaar|passport|session|salt|hash/i
type Level = 'info' | 'warn' | 'error'
type Attrs = Record<string, unknown>

/** Flatten to primitives, redact secret-looking keys, and drop whole objects (they carry everything). */
export function scrub(a: Attrs = {}): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  for (const [k, v] of Object.entries(a)) {
    if (v === undefined || v === null) continue
    if (SECRET_KEY.test(k)) { out[k] = '[redacted]'; continue }
    out[k] = typeof v === 'number' || typeof v === 'boolean' ? v : typeof v === 'object' ? '[object omitted]' : String(v).slice(0, 300)
  }
  return out
}

/** For Sentry's own log objects: blank out secret-looking keys, leave everything else untouched. */
export function redactKeys(a: Record<string, unknown> = {}) {
  return Object.fromEntries(Object.entries(a).map(([k, v]) => [k, SECRET_KEY.test(k) ? '[redacted]' : v]))
}

/** One structured JSON line (Cloudflare real-time logs) plus the same fields to Sentry Logs. */
export function emit(level: Level, message: string, attrs?: Attrs) {
  const a = scrub(attrs)
  console[level === 'info' ? 'log' : level](JSON.stringify({ level, message, ...a, at: new Date().toISOString() }))
  try { Sentry.logger[level](message, a) } catch { /* logging must never break a request */ }
}

export const log = {
  info: (m: string, a?: Attrs) => emit('info', m, a),
  warn: (m: string, a?: Attrs) => emit('warn', m, a),
  error: (m: string, a?: Attrs) => emit('error', m, a)
}

export type RequestLog = { requestId: string; userId?: number }

/** Logger bound to the current request: every line carries requestId and (when signed in) userId. */
export function lg(ctx: RequestLog) {
  const base = (): Attrs => ({ requestId: ctx.requestId, userId: ctx.userId })
  return {
    info: (m: string, a?: Attrs) => emit('info', m, { ...base(), ...a }),
    warn: (m: string, a?: Attrs) => emit('warn', m, { ...base(), ...a }),
    error: (m: string, a?: Attrs) => emit('error', m, { ...base(), ...a })
  }
}

/**
 * Options for the Cloudflare Sentry wrapper. With no SENTRY_DSN the wrapper is
 * skipped entirely, so local runs and unconfigured deploys are unaffected.
 */
export function sentryOptions(dsn: string | undefined) {
  if (!dsn) return null
  return {
    dsn,
    enableLogs: true,
    tracesSampleRate: 0.1,
    // Camera 5: nothing secret leaves the app, even if a future log line slips.
    beforeSendLog: (l: any) => ({ ...l, attributes: redactKeys(l.attributes) })
  }
}

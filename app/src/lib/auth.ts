import type { D1Database, Role, User } from '../types'

export const SESSION_COOKIE = 'ia_session'
const SESSION_DAYS = 14
const PBKDF2_ITERATIONS = 100_000

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function randomToken(bytes = 32): string {
  const arr = new Uint8Array(bytes)
  crypto.getRandomValues(arr)
  return toHex(arr.buffer)
}

export async function hashPassword(password: string, salt: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: PBKDF2_ITERATIONS },
    key,
    256
  )
  return toHex(bits)
}

export async function verifyPassword(password: string, salt: string, expected: string): Promise<boolean> {
  const actual = await hashPassword(password, salt)
  if (actual.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i)
  return diff === 0
}

export async function createSession(db: D1Database, userId: number): Promise<string> {
  const token = randomToken(32)
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString()
  await db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').bind(token, userId, expires).run()
  await db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").bind(userId).run()
  return token
}

/** Cookie attributes for the session cookie (httpOnly, Lax, 14 days). */
export function sessionCookieOptions(url: string) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    path: '/',
    secure: url.startsWith('https:'),
    maxAge: SESSION_DAYS * 86400
  }
}

/** Session token from the cookie, or a Bearer token for API clients. */
export function getSessionToken(req: Request): string | null {
  const cookie = req.headers.get('cookie') ?? ''
  const m = cookie.match(/(?:^|;\s*)ia_session=([^;]+)/)
  if (m) return decodeURIComponent(m[1])
  return req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || null
}

export async function destroySession(db: D1Database, req: Request) {
  const token = getSessionToken(req)
  if (token) await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run()
}

export async function getUserFromRequest(db: D1Database, req: Request): Promise<User | null> {
  const token = getSessionToken(req)
  if (!token) return null
  const row = await db
    .prepare(
      `SELECT u.id, u.email, u.name, u.role, u.is_premium, u.telegram_id, u.active, u.created_at, u.last_login_at,
              u.phone, u.target_exam, u.state, u.city, u.qualification
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token = ? AND s.expires_at > datetime('now') AND u.active = 1`
    )
    .bind(token)
    .first<User>()
  return row ?? null
}

/** Fresh user row by id (used after profile updates and sign-up). */
export async function getUserById(db: D1Database, id: number): Promise<User | null> {
  return (
    (await db
      .prepare(
        `SELECT id, email, name, role, is_premium, telegram_id, active, created_at, last_login_at,
                phone, target_exam, state, city, qualification
           FROM users WHERE id = ?`
      )
      .bind(id)
      .first<User>()) ?? null
  )
}

export const isStaff = (u: User) => u.role === 'admin' || u.role === 'creator'

export const STAFF_ROLES: Role[] = ['admin', 'creator']

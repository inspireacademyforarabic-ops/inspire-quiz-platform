import { body, createRoutes, json, type Route } from '@/server/http'
import type { User } from '@/types'
import { createSession, destroySession, getUserById, getUserFromRequest, hashPassword, randomToken, SESSION_COOKIE, sessionCookieOptions, verifyPassword } from '@/lib/auth'
import { logActivity } from '@/lib/util'
import { anonymiseUser, consumeResetToken } from '@/lib/account'
import { EXAMS, QUALS, STATES, parseDetails } from '@/lib/details'
import { checkOtp, deliverOtp, findUserByIdentifier, issueOtp, phoneOf, sha256Hex, type Purpose } from '@/lib/otp'

export const dynamic = 'force-dynamic'

const publicUser = (u: User) => ({ id: u.id, email: u.email, name: u.name, role: u.role, is_premium: Boolean(u.is_premium), telegram_linked: Boolean(u.telegram_id), phone: u.phone ?? '', target_exam: u.target_exam ?? '', state: u.state ?? '', city: u.city ?? '', qualification: u.qualification ?? '' })

/** Sets the session cookie on a JSON response. */
const withSession = (data: unknown, token: string, url: string) => {
  const res = json(data)
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(url))
  return res
}

const routes: Route[] = [
  {
    method: 'POST',
    path: '/login',
    handler: async ({ req, db, url, log }) => {
      const b = await body(req)
      const ident = String(b.identifier ?? b.email ?? '').trim()
      const password = String(b.password ?? '')
      if (!ident || !password) return json({ error: 'Email or phone number and password are required' }, 400)
      const found = await findUserByIdentifier(db, ident) // email, or a 10-digit phone number
      const email = (found?.email ?? ident).toLowerCase()
      const row = await db.prepare('SELECT * FROM users WHERE lower(email) = ?').bind(email).first<User & { password_hash: string; salt: string }>()
      if (!row || !row.active) { log.warn('login failed', { reason: 'unknown_or_inactive', emailDomain: email.split('@')[1] }); return json({ error: 'Invalid email or password' }, 401) }
      const ok = await verifyPassword(password, row.salt, row.password_hash)
      if (!ok) { log.warn('login failed', { reason: 'wrong_password', userId: row.id }); return json({ error: 'Invalid email or password' }, 401) }
      const token = await createSession(db, row.id)
      log.info('login ok', { userId: row.id, role: row.role })
      return withSession({ user: publicUser(row) }, token, url.href)
    }
  },
  {
    method: 'GET',
    path: '/options',
    handler: () => json({ exams: EXAMS, qualifications: QUALS, states: STATES })
  },
  {
    method: 'POST',
    path: '/register',
    handler: async ({ req, db, url, log }) => {
      const b = await body(req)
      const email = String(b.email ?? '').trim().toLowerCase()
      const password = String(b.password ?? '')
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'Enter a valid email address' }, 400)
      const det = parseDetails(b)
      if (!det.ok) return json({ error: det.error }, 400)
      const { name, phone, exam, state, city, qualification } = det.value
      if (b.agree !== true) return json({ error: 'Please accept the Terms and the Privacy Policy' }, 400)
      if (password.length < 8) return json({ error: 'Password must be at least 8 characters' }, 400)
      const setting = await db.prepare("SELECT value FROM settings WHERE key = 'allow_self_registration'").first<{ value: string }>()
      if (setting && setting.value === 'false') { log.warn('signup blocked', { reason: 'self_registration_disabled' }); return json({ error: 'Self-registration is disabled. Ask your academy administrator for an account.' }, 403) }
      const exists = await db.prepare('SELECT id FROM users WHERE lower(email) = ?').bind(email).first()
      if (exists) return json({ error: 'An account with this email already exists' }, 409)
      if (phone && (await db.prepare('SELECT id FROM users WHERE phone = ?').bind(phone).first())) return json({ error: 'An account with this phone number already exists' }, 409)
      const salt = randomToken(16)
      const hash = await hashPassword(password, salt)
      const res = await db.prepare("INSERT INTO users (email, name, role, password_hash, salt, phone, target_exam, state, city, qualification, consent_at) VALUES (?, ?, 'student', ?, ?, ?, ?, ?, ?, ?, ?)").bind(email, name, hash, salt, phone, exam, state, city, qualification, new Date().toISOString()).run()
      const id = res.meta.last_row_id
      await logActivity(db, id, 'student_joined', `${name} joined as a student`, 'user', id)
      const token = await createSession(db, id)
      const user = await getUserById(db, id)
      log.info('signup ok', { userId: id })
      return withSession({ user: user ? publicUser(user) : null }, token, url.href)
    }
  },
  {
    method: 'POST',
    path: '/logout',
    handler: async ({ req, db }) => {
      await destroySession(db, req)
      const res = json({ ok: true })
      res.cookies.set(SESSION_COOKIE, '', { path: '/', maxAge: 0 })
      return res
    }
  },
  {
    method: 'GET',
    path: '/me',
    handler: async ({ req, db }) => {
      const user = await getUserFromRequest(db, req)
      if (!user) return json({ user: null })
      return json({ user: publicUser(user) })
    }
  },
  {
    method: 'PUT',
    path: '/profile',
    handler: async ({ req, db, log }) => {
      const user = await getUserFromRequest(db, req)
      if (!user) return json({ error: 'Please sign in' }, 401)
      if (user.role !== 'student') return json({ error: 'Only students have these details' }, 403)
      const det = parseDetails(await body(req))
      if (!det.ok) return json({ error: det.error }, 400)
      const { name, phone, exam, state, city, qualification } = det.value
      if (await db.prepare('SELECT id FROM users WHERE phone = ? AND id != ?').bind(phone, user.id).first()) return json({ error: 'That phone number is used by another account' }, 409)
      await db.prepare('UPDATE users SET name = ?, phone = ?, target_exam = ?, state = ?, city = ?, qualification = ? WHERE id = ?').bind(name, phone, exam, state, city, qualification, user.id).run()
      log.info('profile updated', { userId: user.id })
      const fresh = await getUserById(db, user.id)
      return json({ user: fresh ? publicUser(fresh) : null })
    }
  },
  {
    method: 'POST',
    path: '/change-password',
    handler: async ({ req, db, log }) => {
      const user = await getUserFromRequest(db, req)
      if (!user) return json({ error: 'Authentication required' }, 401)
      const b = await body(req)
      const current = String(b.current_password ?? '')
      const next = String(b.new_password ?? '')
      if (next.length < 8) return json({ error: 'New password must be at least 8 characters' }, 400)
      const row = await db.prepare('SELECT password_hash, salt FROM users WHERE id = ?').bind(user.id).first<{ password_hash: string; salt: string }>()
      if (!row || !(await verifyPassword(current, row.salt, row.password_hash))) return json({ error: 'Current password is incorrect' }, 400)
      const salt = randomToken(16)
      const hash = await hashPassword(next, salt)
      await db.prepare('UPDATE users SET password_hash = ?, salt = ? WHERE id = ?').bind(hash, salt, user.id).run()
      log.info('password changed', { userId: user.id })
      return json({ ok: true })
    }
  },
  {
    // One-time reset link (created by an admin from the Students page). Signs the student out everywhere.
    method: 'POST',
    path: '/reset',
    handler: async ({ req, db, log }) => {
      const b = await body(req)
      const password = String(b.password ?? '')
      if (password.length < 8) return json({ error: 'Password must be at least 8 characters' }, 400)
      const r = await consumeResetToken(db, String(b.token ?? ''), password)
      if (!r.ok) {
        log.warn('password reset rejected', { reason: r.reason })
        return json({ error: 'This reset link is not valid any more. Ask your teacher for a new one.' }, 400)
      }
      log.info('password reset completed', { userId: r.userId })
      return json({ ok: true })
    }
  },
  {
    // Students can delete their own account: personal details are removed, results are kept without them.
    method: 'DELETE',
    path: '/me',
    handler: async ({ req, db, log }) => {
      const user = await getUserFromRequest(db, req)
      if (!user) return json({ error: 'Authentication required' }, 401)
      if (user.role !== 'student') return json({ error: 'Staff accounts are removed by an administrator, not from here.' }, 403)
      const b = await body(req)
      const row = await db.prepare('SELECT password_hash, salt FROM users WHERE id = ?').bind(user.id).first<{ password_hash: string; salt: string }>()
      if (!row || !(await verifyPassword(String(b.password ?? ''), row.salt, row.password_hash))) {
        log.warn('account deletion refused', { userId: user.id, reason: 'wrong_password' })
        return json({ error: 'Password is incorrect' }, 400)
      }
      await anonymiseUser(db, user.id)
      await destroySession(db, req)
      log.info('account deleted', { userId: user.id })
      const res = json({ ok: true })
      res.cookies.set(SESSION_COOKIE, '', { path: '/', maxAge: 0 })
      return res
    }
  },
  {
    // ---- One-time codes: sign in without a password, or reset a forgotten password ----
    method: 'POST',
    path: '/otp/request',
    handler: async ({ req, env, db, url, log }) => {
      const b = await body(req)
      const idv = String(b.identifier ?? '').trim()
      const purpose: Purpose = b.purpose === 'reset' ? 'reset' : 'login'
      if (!idv || idv.length > 120) return json({ error: 'Enter your email or phone number' }, 400)
      const generic = { ok: true, message: 'If an account exists, a code has been sent.' }
      const u = await findUserByIdentifier(db, idv)
      if (!u || !u.active) { log.warn('otp requested for unknown account', { purpose }); return json(generic) } // same answer: no account probing
      const ip = req.headers.get('cf-connecting-ip') || ''
      const r = await issueOtp(db, u.id, purpose, ip ? await sha256Hex(ip) : '')
      if (!r.ok) {
        log.warn('otp rate limited', { userId: u.id, purpose, reason: r.reason })
        return json({ error: r.reason === 'cooldown' ? 'Please wait 30 seconds before asking for another code.' : 'Too many codes requested. Try again in 15 minutes.' }, 429)
      }
      const demo = env.DEMO_MODE === 'true' || url.hostname === 'localhost' || url.hostname === '127.0.0.1'
      const to = idv.includes('@') ? u.email : u.phone
      const sent = to ? await deliverOtp(env, to, r.code, purpose) : false
      if (!sent && !demo) log.error('otp could not be delivered: set OTP_WEBHOOK_URL', { userId: u.id })
      log.info('otp issued', { userId: u.id, purpose, delivered: sent })
      return json(demo ? { ...generic, dev_code: r.code } : generic) // the code is returned only on localhost or when DEMO_MODE=true
    }
  },
  {
    method: 'POST',
    path: '/otp/login',
    handler: async ({ req, db, url, log }) => {
      const b = await body(req)
      const u = await findUserByIdentifier(db, String(b.identifier ?? ''))
      const bad = () => json({ error: 'That code is not correct or has expired.' }, 400)
      if (!u || !u.active) return bad()
      const r = await checkOtp(db, u.id, 'login', String(b.code ?? ''))
      if (!r.ok) { log.warn('otp login failed', { userId: u.id, reason: r.reason }); return bad() }
      const token = await createSession(db, u.id)
      log.info('login ok', { userId: u.id, method: 'otp' })
      const user = await getUserById(db, u.id)
      return withSession({ user: user ? publicUser(user) : null }, token, url.href)
    }
  },
  {
    method: 'POST',
    path: '/otp/reset',
    handler: async ({ req, db, log }) => {
      const b = await body(req)
      const password = String(b.password ?? '')
      if (password.length < 8) return json({ error: 'Password must be at least 8 characters' }, 400)
      const u = await findUserByIdentifier(db, String(b.identifier ?? ''))
      const bad = () => json({ error: 'That code is not correct or has expired.' }, 400)
      if (!u || !u.active) return bad()
      const r = await checkOtp(db, u.id, 'reset', String(b.code ?? ''))
      if (!r.ok) { log.warn('otp reset failed', { userId: u.id, reason: r.reason }); return bad() }
      const salt = randomToken(16)
      await db.batch([
        db.prepare('UPDATE users SET password_hash = ?, salt = ? WHERE id = ?').bind(await hashPassword(password, salt), salt, u.id),
        db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id)
      ])
      log.info('password reset with otp', { userId: u.id })
      return json({ ok: true })
    }
  }
]

export const GET = createRoutes(routes)
export const POST = createRoutes(routes)
export const PUT = createRoutes(routes)
export const DELETE = createRoutes(routes)

import { NextResponse } from 'next/server'
import { body, createRoutes, json, type Route } from '@/server/http'
import type { D1Database, D1PreparedStatement } from '@/types'
import { STAFF_ROLES } from '@/lib/auth'
import { createResetToken } from '@/lib/account'
import { getQuiz, getQuizQuestions } from '@/lib/quiz'
import { normalizeDraft, parseCsv, parseQuestionText } from '@/lib/parser'
import { aiConfigured, generateQuestions } from '@/lib/ai'
import { bool, logActivity, toCsv, toInt, toNum } from '@/lib/util'

export const dynamic = 'force-dynamic'

/* ---------- quizzes: shared field handling ---------- */
const NUM = ['duration_minutes', 'attempt_limit', 'pass_mark', 'marks_per_question', 'negative_marks', 'price']
const BOOL = ['shuffle_questions', 'shuffle_options', 'show_answers', 'is_paid', 'premium_only']
const TXT = ['title', 'description', 'instructions', 'subject', 'topic', 'difficulty', 'status', 'mode', 'start_at', 'end_at', 'access_type']

async function saveQuiz(db: D1Database, id: number | null, b: any, uid: number) {
  const f: Record<string, unknown> = {}
  for (const k of TXT) if (k in b) f[k] = b[k] === '' ? null : String(b[k] ?? '')
  for (const k of NUM) if (k in b) f[k] = b[k] === '' || b[k] === null ? (k === 'duration_minutes' ? null : 0) : toNum(b[k])
  for (const k of BOOL) if (k in b) f[k] = bool(b[k])
  if (f.status === 'published') f.published_at = new Date().toISOString()
  if (id === null) { f.title = f.title || 'Untitled quiz'; f.created_by = uid }
  const keys = Object.keys(f)
  if (id === null) { const r = await db.prepare(`INSERT INTO quizzes (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).bind(...keys.map((k) => f[k])).run(); return r.meta.last_row_id }
  if (keys.length) await db.prepare(`UPDATE quizzes SET ${keys.map((k) => k + '=?').join(',')}, updated_at=datetime('now') WHERE id=?`).bind(...keys.map((k) => f[k]), id).run()
  return id
}

const csv = (text: string, filename: string) =>
  new NextResponse(text, {
    status: 200,
    headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${filename}"` }
  })

const routes: Route[] = [
  /* ---------- overview, meta, settings ---------- */
  {
    method: 'GET',
    path: '/overview',
    roles: STAFF_ROLES,
    handler: async ({ db }) => {
      const t = await db.prepare(`SELECT (SELECT COUNT(*) FROM quizzes WHERE status!='archived') quizzes, (SELECT COUNT(*) FROM users WHERE role='student' AND active=1) students,
        (SELECT COUNT(*) FROM attempts WHERE status!='in_progress') attempts, (SELECT ROUND(AVG(percent),1) FROM attempts WHERE status='submitted') avg`).first()
      const days = (await db.prepare(`SELECT substr(submitted_at,1,10) d, COUNT(*) n, ROUND(AVG(percent),1) a FROM attempts WHERE status='submitted' AND submitted_at >= date('now','-14 day') GROUP BY d ORDER BY d`).all()).results
      const activity = (await db.prepare('SELECT message, created_at FROM activity_log ORDER BY created_at DESC, id DESC LIMIT 8').all()).results
      return json({ totals: t, days, activity })
    }
  },
  {
    method: 'GET',
    path: '/meta',
    roles: STAFF_ROLES,
    handler: async ({ db }) =>
      json({
        students: (await db.prepare("SELECT u.id,u.name,u.email,u.phone,u.target_exam,u.state,u.city,u.qualification,u.created_at,u.is_premium,u.last_login_at,(SELECT COUNT(*) FROM attempts a WHERE a.user_id=u.id AND a.status!='in_progress') attempts,(SELECT ROUND(AVG(percent),1) FROM attempts a WHERE a.user_id=u.id AND a.status='submitted') avg FROM users u WHERE role='student' ORDER BY name").all()).results,
        batches: (await db.prepare('SELECT id,name FROM batches ORDER BY name').all()).results
      })
  },
  {
    method: 'GET',
    path: '/students.csv',
    roles: STAFF_ROLES,
    handler: async ({ db, log }) => {
      const rows = (await db.prepare("SELECT u.name,u.email,u.phone,u.target_exam,u.state,u.city,u.qualification,u.created_at,u.is_premium,u.active,(SELECT COUNT(*) FROM attempts a WHERE a.user_id=u.id AND a.status!='in_progress') attempts FROM users u WHERE u.role='student' AND u.email NOT LIKE 'deleted-%@deleted.invalid' ORDER BY u.name").all()).results as any[]
      log.info('students exported', { rows: rows.length })
      return csv(toCsv(['Name', 'Email', 'Phone', 'Exam', 'State', 'City', 'Qualification', 'Joined', 'Plan', 'Active', 'Attempts'], rows.map((r) => [r.name, r.email, r.phone, r.target_exam, r.state, r.city, r.qualification, r.created_at, r.is_premium ? 'Premium' : 'Free', r.active ? 'Yes' : 'No', r.attempts])), 'inspire-students.csv')
    }
  },
  {
    method: 'POST',
    path: '/students/:id/reset-link',
    roles: STAFF_ROLES,
    handler: async ({ db, env, url, user, log }, params) => {
      const id = toInt(params.id)
      const target = await db.prepare("SELECT id FROM users WHERE id = ? AND role = 'student' AND active = 1").bind(id).first()
      if (!target) return json({ error: 'Student not found' }, 404)
      const { token, expiresAt } = await createResetToken(db, id, user!.id)
      log.info('password reset link created', { targetUserId: id, expiresAt })
      const base = (env.APP_URL || url.origin).replace(/\/$/, '')
      return json({ url: `${base}/#/reset/${token}`, expires_at: expiresAt })
    }
  },
  {
    method: 'GET',
    path: '/settings',
    roles: STAFF_ROLES,
    handler: ({ env }) => json({ ai: aiConfigured(env), telegram: Boolean(env.TELEGRAM_BOT_TOKEN), monitoring: Boolean(env.SENTRY_DSN), otp: Boolean(env.OTP_WEBHOOK_URL), payments: false })
  },
  {
    // 5-minute test (docs/LOGS-KIT.md): proves an error reaches Sentry with its requestId. Staff only.
    method: 'GET',
    path: '/_test-error',
    roles: STAFF_ROLES,
    handler: ({ log }) => { log.error('test error requested'); throw new Error('Test error from /api/staff/_test-error') }
  },

  /* ---------- question bank ---------- */
  {
    method: 'GET',
    path: '/questions',
    roles: STAFF_ROLES,
    handler: async ({ db, req }) => {
      const q = req.nextUrl.searchParams.get('q'), subject = req.nextUrl.searchParams.get('subject'), type = req.nextUrl.searchParams.get('type'), difficulty = req.nextUrl.searchParams.get('difficulty')
      const w: string[] = [], b: unknown[] = []
      if (q) { w.push('(text LIKE ? OR topic LIKE ?)'); b.push(`%${q}%`, `%${q}%`) }
      if (subject) { w.push('subject = ?'); b.push(subject) }
      if (type) { w.push('type = ?'); b.push(type) }
      if (difficulty) { w.push('difficulty = ?'); b.push(difficulty) }
      const r = await db.prepare(`SELECT * FROM questions ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY id DESC LIMIT 300`).bind(...b).all()
      return json({ questions: r.results })
    }
  },
  {
    method: 'POST',
    path: '/questions',
    roles: STAFF_ROLES,
    handler: async ({ db, req, user, log }) => {
      const b = await body(req)
      const list = (Array.isArray(b.questions) ? b.questions : [b]).map(normalizeDraft).filter(Boolean) as any[]
      if (!list.length) return json({ error: 'No valid question found. Check the text, options and correct answer.' }, 400)
      const ids: number[] = []
      for (const d of list) {
        const r = await db.prepare('INSERT INTO questions (type,text,options_json,correct_json,explanation,subject,topic,difficulty,created_by) VALUES (?,?,?,?,?,?,?,?,?)')
          .bind(d.type, d.text, JSON.stringify(d.options ?? []), JSON.stringify(d.correct), d.explanation, d.subject ?? b.subject ?? null, d.topic ?? b.topic ?? null, d.difficulty ?? 'medium', user!.id).run()
        ids.push(r.meta.last_row_id)
      }
      log.info('questions added', { count: ids.length })
      return json({ ids })
    }
  },
  {
    method: 'DELETE',
    path: '/questions/:id',
    roles: STAFF_ROLES,
    handler: async ({ db }, params) => { await db.prepare('DELETE FROM questions WHERE id = ?').bind(toInt(params.id)).run(); return json({ ok: true }) }
  },
  {
    // Import / AI return drafts only; nothing is saved until the creator reviews them and posts to /questions.
    method: 'POST',
    path: '/import',
    roles: STAFF_ROLES,
    handler: async ({ req }) => {
      const { text = '', format = 'text' } = await body(req)
      return json(format === 'csv' ? parseCsv(String(text)) : parseQuestionText(String(text)))
    }
  },
  {
    method: 'POST',
    path: '/ai',
    roles: STAFF_ROLES,
    handler: async ({ req, env, log }) => {
      if (!aiConfigured(env)) { log.warn('ai generation unavailable', { reason: 'no_api_key' }); return json({ error: 'AI generation needs an OPENAI_API_KEY secret (see README). Import and manual entry still work.' }, 503) }
      const b = await body(req)
      try { return json({ questions: await generateQuestions(env, { topic: String(b.topic ?? ''), subject: b.subject, count: toInt(b.count, 5), difficulty: b.difficulty ?? 'mixed', types: ['mcq'] }) }) }
      catch (e: any) { log.error('ai generation failed', { topic: String(b.topic ?? '').slice(0, 80), error: e?.message }); return json({ error: e.message || 'AI request failed' }, 502) }
    }
  },

  /* ---------- quizzes ---------- */
  {
    method: 'GET',
    path: '/quizzes',
    roles: STAFF_ROLES,
    handler: async ({ db }) => {
      const r = await db.prepare(`SELECT z.*, (SELECT COUNT(*) FROM quiz_questions WHERE quiz_id=z.id) question_count, (SELECT COUNT(*) FROM attempts WHERE quiz_id=z.id AND status!='in_progress') attempts FROM quizzes z ORDER BY z.updated_at DESC, z.id DESC`).all()
      return json({ quizzes: r.results })
    }
  },
  {
    method: 'GET',
    path: '/quizzes/:id',
    roles: STAFF_ROLES,
    handler: async ({ db }, params) => {
      const id = toInt(params.id), quiz = await getQuiz(db, id)
      if (!quiz) return json({ error: 'Quiz not found' }, 404)
      const asg = (await db.prepare('SELECT user_id, batch_id FROM quiz_assignments WHERE quiz_id = ?').bind(id).all<{ user_id: number | null; batch_id: number | null }>()).results ?? []
      return json({ quiz, questions: await getQuizQuestions(db, id), user_ids: asg.filter((a) => a.user_id).map((a) => a.user_id), batch_ids: asg.filter((a) => a.batch_id).map((a) => a.batch_id) })
    }
  },
  {
    method: 'POST',
    path: '/quizzes',
    roles: STAFF_ROLES,
    handler: async ({ db, req, user, log }) => {
      const b = await body(req), id = await saveQuiz(db, null, { ...b, status: 'draft' }, user!.id)
      await logActivity(db, user!.id, 'quiz_created', `Quiz “${b.title || 'Untitled quiz'}” created`, 'quiz', id)
      log.info('quiz created', { quizId: id })
      return json({ id })
    }
  },
  {
    method: 'PUT',
    path: '/quizzes/:id',
    roles: STAFF_ROLES,
    handler: async ({ db, req, user, log }, params) => {
      const id = toInt(params.id), b = await body(req)
      if (!(await getQuiz(db, id))) return json({ error: 'Quiz not found' }, 404)
      if (b.status === 'published') {
        const n = Array.isArray(b.question_ids) ? b.question_ids.length : (await db.prepare('SELECT COUNT(*) n FROM quiz_questions WHERE quiz_id=?').bind(id).first<{ n: number }>())?.n ?? 0
        if (!n) return json({ error: 'Add at least one question before publishing.' }, 400)
      }
      await saveQuiz(db, id, b, user!.id)
      const S: D1PreparedStatement[] = []
      if (Array.isArray(b.question_ids)) {
        S.push(db.prepare('DELETE FROM quiz_questions WHERE quiz_id=?').bind(id))
        b.question_ids.forEach((q: number, i: number) => S.push(db.prepare('INSERT OR IGNORE INTO quiz_questions (quiz_id,question_id,position) VALUES (?,?,?)').bind(id, toInt(q), i)))
      }
      if (Array.isArray(b.user_ids) || Array.isArray(b.batch_ids)) {
        S.push(db.prepare('DELETE FROM quiz_assignments WHERE quiz_id=?').bind(id))
        for (const u of b.user_ids ?? []) S.push(db.prepare('INSERT INTO quiz_assignments (quiz_id,user_id) VALUES (?,?)').bind(id, toInt(u)))
        for (const g of b.batch_ids ?? []) S.push(db.prepare('INSERT INTO quiz_assignments (quiz_id,batch_id) VALUES (?,?)').bind(id, toInt(g)))
      }
      if (S.length) await db.batch(S)
      if (b.status) await logActivity(db, user!.id, 'quiz_status', `Quiz #${id} set to ${b.status}`, 'quiz', id)
      log.info('quiz updated', { quizId: id, status: b.status ?? 'unchanged', questions: Array.isArray(b.question_ids) ? b.question_ids.length : 'unchanged' })
      return json({ ok: true })
    }
  },
  {
    method: 'POST',
    path: '/quizzes/:id/duplicate',
    roles: STAFF_ROLES,
    handler: async ({ db, user, log }, params) => {
      const id = toInt(params.id), q = await getQuiz(db, id)
      if (!q) return json({ error: 'Quiz not found' }, 404)
      const nid = await saveQuiz(db, null, { ...q, title: q.title + ' (copy)', status: 'draft' }, user!.id)
      await db.prepare('INSERT INTO quiz_questions (quiz_id,question_id,position,marks) SELECT ?,question_id,position,marks FROM quiz_questions WHERE quiz_id=?').bind(nid, id).run()
      log.info('quiz duplicated', { quizId: id, newQuizId: nid })
      return json({ id: nid })
    }
  },

  /* ---------- results (+CSV) ---------- */
  {
    method: 'GET',
    path: '/results',
    roles: STAFF_ROLES,
    handler: async ({ db, req, log }) => {
      const quizId = req.nextUrl.searchParams.get('quiz_id'), userId = req.nextUrl.searchParams.get('user_id'), from = req.nextUrl.searchParams.get('from'), format = req.nextUrl.searchParams.get('format')
      const w = ["a.status!='in_progress'"], b: unknown[] = []
      if (quizId) { w.push('a.quiz_id=?'); b.push(toInt(quizId)) }
      if (userId) { w.push('a.user_id=?'); b.push(toInt(userId)) }
      if (from) { w.push('a.submitted_at >= ?'); b.push(from) }
      const rows = (await db.prepare(`SELECT a.id,u.name student,u.email,z.title quiz,z.subject,a.mode,a.submitted_at,a.score,a.max_score,a.percent,a.passed,a.time_taken_sec FROM attempts a JOIN users u ON u.id=a.user_id JOIN quizzes z ON z.id=a.quiz_id WHERE ${w.join(' AND ')} ORDER BY a.submitted_at DESC LIMIT 1000`).bind(...b).all<any>()).results ?? []
      if (format === 'csv') {
        log.info('results exported', { rows: rows.length })
        return csv(toCsv(['Student', 'Email', 'Quiz', 'Subject', 'Mode', 'Submitted', 'Score', 'Max', 'Percent', 'Result', 'Seconds'], rows.map((r) => [r.student, r.email, r.quiz, r.subject, r.mode, r.submitted_at, r.score, r.max_score, r.percent, r.passed ? 'Pass' : 'Fail', r.time_taken_sec])), 'inspire-results.csv')
      }
      const dist = [0, 0, 0, 0, 0]; rows.forEach((r) => { dist[Math.min(4, Math.floor((r.percent ?? 0) / 20))]++ })
      return json({ rows, dist })
    }
  }
]

export const GET = createRoutes(routes)
export const POST = createRoutes(routes)
export const PUT = createRoutes(routes)
export const DELETE = createRoutes(routes)

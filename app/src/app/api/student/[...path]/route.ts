import { body, createRoutes, json, type Ctx, type Route } from '@/server/http'
import type { AnswerRecord, D1Database, OrderItem, User } from '@/types'
import { attemptSummary, buildReview, checkAccess, evaluate, getAttempt, getQuiz, getQuizQuestions, isAttemptExpired, publicQuestion, scoreAttempt, startAttempt } from '@/lib/quiz'
import { safeJson, toInt } from '@/lib/util'

export const dynamic = 'force-dynamic'

const STUDENT_ROLES = ['student'] as const

async function payload(db: D1Database, a: any, quiz: any) {
  const order = safeJson<OrderItem[]>(a.order_json, []), ans = safeJson<Record<string, AnswerRecord>>(a.answers_json, {})
  const m = new Map((await getQuizQuestions(db, quiz.id)).map((q) => [q.id, q]))
  const questions = order.map((it, i) => (m.has(it.question_id) ? publicQuestion(m.get(it.question_id)!, it, i) : null)).filter(Boolean)
  const answers: Record<string, any> = {}
  for (const it of order) {
    const r = ans[String(it.question_id)]; if (!r) continue
    const o: any = { selected: r.selected ?? [], text: r.text ?? '', flagged: !!r.flagged }
    if (a.mode === 'practice' && (o.selected.length || o.text)) { const q = m.get(it.question_id)!, ev = evaluate(q, it, r); o.correct = ev.correct; o.correct_options = ev.correctDisplayed; o.explanation = q.explanation }
    answers[it.question_id] = o
  }
  return { attempt: { id: a.id, mode: a.mode, status: a.status, deadline_at: a.deadline_at, quiz_title: quiz.title, instructions: quiz.instructions }, questions, answers }
}

async function ownAttempt(ctx: Ctx, id: number) {
  const a = await getAttempt(ctx.db, id)
  if (!a || a.user_id !== (ctx.user as User).id) return null
  const quiz = await getQuiz(ctx.db, a.quiz_id)
  if (!quiz) return null
  return { a, quiz }
}

const reveal = (a: any, quiz: any) => a.mode === 'practice' || Boolean(quiz.show_answers)

const routes: Route[] = [
  {
    method: 'GET',
    path: '/home',
    roles: [...STUDENT_ROLES],
    handler: async ({ db, user }) => {
      const u = user!
      const quizzes = (await db.prepare("SELECT id,title,description,instructions,subject,topic,difficulty,mode,duration_minutes,end_at,pass_mark,marks_per_question,negative_marks,is_paid,premium_only,(SELECT COUNT(*) FROM quiz_questions WHERE quiz_id=quizzes.id) question_count FROM quizzes WHERE status='published' ORDER BY id").all<any>()).results ?? []
      const out: any[] = []
      for (const z of quizzes) {
        const acc = await checkAccess(db, (await getQuiz(db, z.id))!, u)
        if (acc.code === 'not_assigned') continue // restricted quizzes stay invisible to unassigned students
        out.push({ ...z, allowed: acc.allowed, reason: acc.reason ?? null, attempts_left: acc.attempts_left, resume_id: acc.in_progress_attempt_id })
      }
      const recent = (await db.prepare("SELECT a.id,z.title,a.mode,a.percent,a.passed,a.submitted_at FROM attempts a JOIN quizzes z ON z.id=a.quiz_id WHERE a.user_id=? AND a.status!='in_progress' ORDER BY a.submitted_at DESC LIMIT 30").bind(u.id).all()).results
      return json({ quizzes: out, recent })
    }
  },
  {
    method: 'POST',
    path: '/quizzes/:id/start',
    roles: [...STUDENT_ROLES],
    handler: async ({ db, req, user, log }, params) => {
      const u = user!, quiz = await getQuiz(db, toInt(params.id))
      if (!quiz) return json({ error: 'Quiz not found' }, 404)
      const acc = await checkAccess(db, quiz, u) // server-side: status, dates, assignment, premium, payment, attempt limit
      if (!acc.allowed) { log.warn('quiz access denied', { quizId: quiz.id, code: acc.code }); return json({ error: acc.reason, code: acc.code }, 403) }
      if (acc.in_progress_attempt_id) return json({ attempt_id: acc.in_progress_attempt_id })
      const b = await body(req)
      const m = quiz.mode === 'both' ? (b.mode === 'practice' ? 'practice' : 'exam') : quiz.mode
      try {
        const at = await startAttempt(db, quiz, u, m)
        log.info('attempt started', { quizId: quiz.id, attemptId: at.id, mode: m })
        return json({ attempt_id: at.id })
      } catch (e: any) {
        log.error('attempt start failed', { quizId: quiz.id, error: e?.message })
        return json({ error: e.message }, 400)
      }
    }
  },
  {
    method: 'GET',
    path: '/attempts/:id',
    roles: [...STUDENT_ROLES],
    handler: async (ctx, params) => {
      const db = ctx.db
      const o = await ownAttempt(ctx, toInt(params.id))
      if (!o) return json({ error: 'Attempt not found' }, 404)
      if (o.a.status === 'in_progress' && isAttemptExpired(o.a)) { await scoreAttempt(db, o.a, o.quiz, 'expired'); ctx.log.info('attempt auto-submitted', { attemptId: o.a.id, reason: 'time_up' }) }
      const a = (await getAttempt(db, o.a.id))!
      if (a.status !== 'in_progress') {
        // Rank among other students' exam attempts on this quiz (best attempt of each student).
        let standing: { rank: number; total: number; percentile: number | null } | null = null
        if (a.mode === 'exam') {
          const r = await db.prepare("SELECT COUNT(*) others, COALESCE(SUM(CASE WHEN best > ? THEN 1 ELSE 0 END),0) higher, COALESCE(SUM(CASE WHEN best < ? THEN 1 ELSE 0 END),0) lower FROM (SELECT user_id, MAX(percent) best FROM attempts WHERE quiz_id = ? AND mode = 'exam' AND status != 'in_progress' AND user_id != ? GROUP BY user_id)").bind(a.percent, a.percent, a.quiz_id, a.user_id).first<{ others: number; higher: number; lower: number }>()
          if (r) standing = { rank: r.higher + 1, total: r.others + 1, percentile: r.others ? Math.round((r.lower / r.others) * 100) : null }
        }
        return json({ done: true, standing, ...(await buildReview(db, a, o.quiz, reveal(a, o.quiz))) })
      }
      return json(await payload(db, a, o.quiz))
    }
  },
  {
    method: 'POST',
    path: '/attempts/:id/answer',
    roles: [...STUDENT_ROLES],
    handler: async (ctx, params) => {
      const db = ctx.db
      const o = await ownAttempt(ctx, toInt(params.id))
      if (!o) return json({ error: 'Attempt not found' }, 404)
      const { a, quiz } = o
      if (a.status !== 'in_progress') return json({ error: 'This attempt has already been submitted.' }, 409)
      if (isAttemptExpired(a)) { await scoreAttempt(db, a, quiz, 'expired'); ctx.log.info('attempt auto-submitted', { attemptId: a.id, reason: 'time_up' }); return json({ error: 'Time is up. Your attempt was submitted automatically.', code: 'expired' }, 410) }
      const b = await body(ctx.req), qid = toInt(b.question_id)
      if (!safeJson<OrderItem[]>(a.order_json, []).some((i) => i.question_id === qid)) return json({ error: 'Unknown question' }, 400)
      const ans = safeJson<Record<string, AnswerRecord>>(a.answers_json, {}), cur = ans[String(qid)] ?? {}
      const locked = a.mode === 'practice' && (cur.selected?.length || cur.text) // practice answers are final so feedback can't be probed
      const next: AnswerRecord = { ...cur, flagged: b.flagged === undefined ? cur.flagged : Boolean(b.flagged), answered_at: new Date().toISOString() }
      if (!locked) { if (Array.isArray(b.selected)) next.selected = b.selected.map((x: unknown) => toInt(x, -1)).filter((x: number) => x >= 0).slice(0, 10); if (typeof b.text === 'string') next.text = b.text.slice(0, 500) }
      ans[String(qid)] = next
      const answersJson = JSON.stringify(ans)
      await db.prepare('UPDATE attempts SET answers_json=? WHERE id=?').bind(answersJson, a.id).run()
      return json((await payload(db, { ...a, answers_json: answersJson }, quiz)).answers[qid] ?? {})
    }
  },
  {
    method: 'POST',
    path: '/attempts/:id/submit',
    roles: [...STUDENT_ROLES],
    handler: async (ctx, params) => {
      const db = ctx.db
      const o = await ownAttempt(ctx, toInt(params.id))
      if (!o) return json({ error: 'Attempt not found' }, 404)
      if (o.a.status === 'in_progress') await scoreAttempt(db, o.a, o.quiz, 'submitted')
      const a = (await getAttempt(db, o.a.id))!
      if (o.a.status === 'in_progress') ctx.log.info('attempt submitted', { attemptId: a.id, quizId: o.quiz.id, mode: a.mode, score: a.score, percent: Math.round(a.percent ?? 0), passed: Boolean(a.passed) })
      return json({ done: true, summary: attemptSummary(a), ...(await buildReview(db, a, o.quiz, reveal(a, o.quiz))) })
    }
  }
]

export const GET = createRoutes(routes)
export const POST = createRoutes(routes)

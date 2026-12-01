import type { Bindings, D1Database, D1PreparedStatement } from '../types'
import { hashPassword, randomToken } from '../lib/auth'
import { log } from '../lib/log'

/* ------------------------------------------------------------------ */
/* Demo data (runs once, on an empty database)                         */
/* ------------------------------------------------------------------ */

let seeded = false

export async function seed(db: D1Database, env: Bindings, host: string) {
  if (seeded) return
  if ((await db.prepare('SELECT COUNT(*) n FROM users').first<{ n: number }>())?.n) { seeded = true; return }
  // Demo data (with its publicly documented password) only on localhost or when DEMO_MODE=true.
  const demo = env.DEMO_MODE === 'true' || host === 'localhost' || host === '127.0.0.1'
  if (!demo) {
    if (env.ADMIN_EMAIL && env.ADMIN_PASSWORD && env.ADMIN_PASSWORD.length >= 8) {
      const s = randomToken(16)
      await db.prepare('INSERT INTO users (id,email,name,role,password_hash,salt) VALUES (1,?,?,?,?,?)').bind(env.ADMIN_EMAIL.trim().toLowerCase(), 'Administrator', 'admin', await hashPassword(env.ADMIN_PASSWORD, s), s).run()
      seeded = true
      log.info('first admin account created')
    } else log.error('no users yet: set ADMIN_EMAIL and ADMIN_PASSWORD (8+ characters) so the first admin can sign in')
    return
  }
  seeded = true
  const salt = randomToken(16)
  const hash = await hashPassword('Inspire@123', salt) // demo password for every demo account
  const names = ['Academy Admin', 'Aisha Rahman', 'Bilal Khan', 'Fatima Noor', 'Hamza Ali', 'Maryam Siddiqui']
  const S: D1PreparedStatement[] = names.map((n, i) =>
    db.prepare('INSERT INTO users (id,email,name,role,password_hash,salt,is_premium) VALUES (?,?,?,?,?,?,?)')
      .bind(i + 1, i ? `student${i}@inspire.academy` : 'admin@inspire.academy', n, i ? 'student' : 'admin', hash, salt, i === 2 ? 1 : 0))
  S.push(db.prepare("INSERT INTO batches (id,name,description,created_by) VALUES (1,'UGC NET Arabic 2026','Morning batch',1)"))
  for (const u of [2, 3, 4]) S.push(db.prepare('INSERT INTO batch_members VALUES (1,?)').bind(u))
  const T = 'Arabic Literature'
  const Q: [string, string, string[], any[], string, string, string][] = [
    ['mcq', "Who composed the Mu'allaqa that opens with “Qifa nabki”?", ["Imru' al-Qais", 'Antara', 'Labid', 'Tarafa'], [0], "It is the opening of Imru' al-Qais's famous ode.", 'Pre-Islamic poetry', 'easy'],
    ['mcq', "How many odes are traditionally collected as the Mu'allaqat?", ['Five', 'Seven', 'Nine', 'Twelve'], [1], 'The classic collection (Hammad al-Rawiya) lists seven.', 'Pre-Islamic poetry', 'easy'],
    ['mcq', "Which Mu'allaqa begins “Amin Umm Awfa dimnatun lam takallami”?", ['Zuhayr', 'Amr ibn Kulthum', 'Al-Harith', 'Al-Nabigha'], [0], 'Zuhayr ibn Abi Sulma, poet of wisdom (hikma).', 'Pre-Islamic poetry', 'medium'],
    ['true_false', "Al-Khansa' is chiefly famous for her love poetry (ghazal).", ['True', 'False'], [1], "She is famous for rithā' (elegies) on her brothers.", 'Pre-Islamic poetry', 'medium'],
    ['short_answer', 'Name the poetic genre in which Abu Nuwas excelled for wine poetry.', [], ['khamriyyat', 'khamriyyah', 'khamriyya'], 'Khamriyyat = wine poems.', 'Abbasid poetry', 'medium'],
    ['mcq', 'Who translated Kalila wa Dimna into Arabic prose?', ["Ibn al-Muqaffa'", 'Al-Jahiz', 'Al-Hariri', 'Ibn Qutayba'], [0], "Ibn al-Muqaffa' made the classic Arabic version.", 'Abbasid prose', 'easy'],
    ['mcq', 'Which work is by Al-Jahiz?', ['Kitab al-Hayawan', 'Risalat al-Ghufran', 'Al-Maqamat', 'Kitab al-Aghani'], [0], 'The Book of Animals.', 'Abbasid prose', 'easy'],
    ['mcq', 'Who is regarded as the pioneer of the Maqama genre?', ['Al-Hamadhani', 'Al-Hariri', 'Ibn Duraid', 'Al-Tawhidi'], [0], "Badi' al-Zaman al-Hamadhani.", 'Abbasid prose', 'medium'],
    ['short_answer', 'Name the author of Al-Bayan wa al-Tabyin.', [], ['al-jahiz', 'jahiz', 'aljahiz'], 'A foundational work on rhetoric by Al-Jahiz.', 'Abbasid prose', 'medium'],
    ['true_false', 'Al-Mutanabbi belongs to the Abbasid period.', ['True', 'False'], [0], 'He lived c. 915–965 CE.', 'Abbasid poetry', 'easy'],
    ['mcq', 'Who wrote Risalat al-Ghufran?', ["Abu al-'Ala al-Ma'arri", 'Al-Buhturi', 'Ibn al-Rumi', 'Abu Tammam'], [0], 'A satirical journey through the afterlife.', 'Abbasid prose', 'hard'],
    ['mcq', 'Which city was founded in 762 CE as the Abbasid capital?', ['Baghdad', 'Damascus', 'Cairo', 'Kufa'], [0], 'Founded by al-Mansur.', 'Abbasid history', 'easy']
  ]
  Q.forEach((q, i) => S.push(db.prepare('INSERT INTO questions (id,type,text,options_json,correct_json,explanation,subject,topic,difficulty,created_by) VALUES (?,?,?,?,?,?,?,?,?,1)')
    .bind(i + 1, q[0], q[1], JSON.stringify(q[2]), JSON.stringify(q[3]), q[4], T, q[5], q[6])))
  const qz = db.prepare('INSERT INTO quizzes (id,title,description,instructions,subject,topic,difficulty,status,mode,duration_minutes,attempt_limit,pass_mark,negative_marks,shuffle_questions,shuffle_options,access_type,premium_only,created_by,published_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)')
  const now = new Date().toISOString()
  S.push(qz.bind(1, 'Pre-Islamic Poetry Basics', 'Mu’allaqat and major poets.', 'Read each question carefully. Wrong answers cost 0.25 marks.', T, 'Pre-Islamic poetry', 'easy', 'published', 'exam', 20, 3, 40, 0.25, 1, 0, 'free', 0, now))
  S.push(qz.bind(2, 'Abbasid Prose & Poetry Practice', 'Practice set with instant feedback.', 'Answers are shown right after you respond.', T, 'Abbasid era', 'medium', 'published', 'both', null, 0, 40, 0, 0, 0, 'restricted', 0, now))
  S.push(qz.bind(3, 'Maqamat Deep Dive (draft)', 'Work in progress.', null, T, 'Maqamat', 'hard', 'draft', 'exam', 30, 1, 50, 0, 0, 0, 'free', 0, null))
  Q.forEach((_, i) => S.push(db.prepare('INSERT INTO quiz_questions (quiz_id,question_id,position) VALUES (?,?,?)').bind(i < 5 ? 1 : 2, i + 1, i)))
  S.push(db.prepare('INSERT INTO quiz_assignments (quiz_id,batch_id) VALUES (2,1)'))
  for (let i = 0; i < 10; i++) {
    const pct = [40, 60, 80, 100, 60, 80, 20, 100, 80, 60][i], when = new Date(Date.now() - (13 - i) * 86400_000).toISOString()
    S.push(db.prepare("INSERT INTO attempts (quiz_id,user_id,mode,status,order_json,started_at,submitted_at,score,max_score,percent,correct_count,wrong_count,unanswered_count,passed,time_taken_sec) VALUES (1,?,'exam','submitted','[]',?,?,?,5,?,?,?,0,?,?)")
      .bind(2 + (i % 5), when, when, pct / 20, pct, pct / 20, 5 - pct / 20, pct >= 40 ? 1 : 0, 300 + i * 40))
    S.push(db.prepare("INSERT INTO activity_log (actor_id,type,message,created_at) VALUES (?,'attempt_submitted',?,?)").bind(2 + (i % 5), `${names[1 + (i % 5)]} scored ${pct}% on “Pre-Islamic Poetry Basics”`, when))
  }
  await db.batch(S)
  log.info('demo data seeded', { users: names.length, quizzes: 3, questions: Q.length })
}

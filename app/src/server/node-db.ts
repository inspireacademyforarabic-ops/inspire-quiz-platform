import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Bindings, D1Database, D1PreparedStatement, D1Result } from '../types'

type RunInfo = { lastInsertRowid?: bigint | number; changes?: number }
type SqliteStatement = {
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
  run(...params: unknown[]): RunInfo
}
type SqliteDatabase = {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
}

function coerce(value: unknown) {
  if (value === undefined) return null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'bigint') return Number(value)
  return value
}

class Stmt implements D1PreparedStatement {
  private params: unknown[] = []
  constructor(private db: SqliteDatabase, private sql: string) {}
  bind(...params: unknown[]) {
    const next = new Stmt(this.db, this.sql)
    next.params = params.map(coerce)
    return next
  }
  private statement() {
    return this.db.prepare(this.sql)
  }
  async first<T = unknown>(colName?: string): Promise<T | null> {
    const row = this.statement().get(...this.params) as Record<string, unknown> | undefined
    if (!row) return null
    if (colName) return (row[colName] as T) ?? null
    return row as T
  }
  async all<T = unknown>(): Promise<D1Result<T>> {
    const results = this.statement().all(...this.params) as T[]
    return { results, success: true, meta: { changes: 0, last_row_id: 0 } }
  }
  async run(): Promise<D1Result> {
    const info = this.statement().run(...this.params)
    return {
      results: [],
      success: true,
      meta: {
        changes: Number(info.changes ?? 0),
        last_row_id: Number(info.lastInsertRowid ?? 0),
      },
    }
  }
}

class NodeD1 implements D1Database {
  constructor(private db: SqliteDatabase) {}
  prepare(query: string) {
    return new Stmt(this.db, query)
  }
  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    this.db.exec('BEGIN')
    try {
      const out: D1Result<T>[] = []
      for (const statement of statements) out.push((await statement.run()) as D1Result<T>)
      this.db.exec('COMMIT')
      return out
    } catch (err) {
      try { this.db.exec('ROLLBACK') } catch { /* already rolled back */ }
      throw err
    }
  }
}

function migrationDir() {
  const candidates = [
    join(process.cwd(), 'migrations'),
    join(process.cwd(), 'app', 'migrations'),
  ]
  return candidates.find((dir) => existsSync(dir))
}

function openDatabase() {
  // Do not require("node:sqlite") literally. Turbopack rewrites that into an
  // external Node cannot load ("Unsupported external type Url").
  const builtin = (process as NodeJS.Process & {
    getBuiltinModule?: (id: string) => { DatabaseSync: new (path: string) => SqliteDatabase }
  }).getBuiltinModule
  if (typeof builtin !== 'function') throw new Error('This Node version cannot open the SQLite database')
  const { DatabaseSync } = builtin.call(process, 'node:' + 'sqlite')
  const file = process.env.DATABASE_PATH || (process.env.VERCEL ? '/tmp/inspire-academy.sqlite' : join(process.cwd(), 'data', 'inspire-academy.sqlite'))
  mkdirSync(dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA foreign_keys = ON')
  const ready = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()
  if (!ready) {
    const dir = migrationDir()
    if (!dir) throw new Error('Database migrations were not found')
    const files = readdirSync(dir).filter((name) => name.endsWith('.sql')).sort()
    db.exec('BEGIN')
    try {
      for (const name of files) db.exec(readFileSync(join(dir, name), 'utf8'))
      db.exec('COMMIT')
    } catch (err) {
      try { db.exec('ROLLBACK') } catch { /* ignore */ }
      throw err
    }
  }
  return db
}

let database: D1Database | undefined

export function getNodeDatabase(): D1Database {
  if (!database) database = new NodeD1(openDatabase())
  return database
}

/** Used when the app is not running inside Cloudflare (for example on Vercel). */
export function nodeBindings(): Bindings {
  return {
    DB: getNodeDatabase(),
    DEMO_MODE: process.env.DEMO_MODE || 'true',
    ADMIN_EMAIL: process.env.ADMIN_EMAIL,
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
    OPENAI_MODEL: process.env.OPENAI_MODEL,
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    APP_URL: process.env.APP_URL,
    SENTRY_DSN: process.env.SENTRY_DSN,
    OTP_WEBHOOK_URL: process.env.OTP_WEBHOOK_URL,
    OTP_WEBHOOK_TOKEN: process.env.OTP_WEBHOOK_TOKEN,
    OPERATOR_NAME: process.env.OPERATOR_NAME,
    CONTACT_EMAIL: process.env.CONTACT_EMAIL,
    LEGAL_REVIEWED: process.env.LEGAL_REVIEWED,
  }
}

import { DatabaseSync } from 'node:sqlite'
import type { SqlDriver, SqlValue } from '../src/lib/db/driver'

/** Node's built-in SQLite behind the same interface the app gives expo-sqlite. */
export function nodeDriver(): SqlDriver & { close(): void } {
  const db = new DatabaseSync(':memory:')
  return {
    exec: async (sql) => {
      db.exec(sql)
    },
    run: async (sql, params: SqlValue[] = []) => ({ changes: Number(db.prepare(sql).run(...params).changes) }),
    all: async <Row>(sql: string, params: SqlValue[] = []) => db.prepare(sql).all(...params) as Row[],
    get: async <Row>(sql: string, params: SqlValue[] = []) => (db.prepare(sql).get(...params) as Row | undefined) ?? null,
    transaction: async (task) => {
      db.exec('BEGIN')
      try {
        await task()
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    close: () => db.close(),
  }
}

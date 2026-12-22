import * as SQLite from 'expo-sqlite'
import type { SqlDriver } from './driver'

/** expo-sqlite behind the repository's driver interface. */
export function expoDriver(db: SQLite.SQLiteDatabase): SqlDriver {
  return {
    exec: (sql) => db.execAsync(sql),
    run: async (sql, params = []) => {
      const result = await db.runAsync(sql, params)
      return { changes: result.changes }
    },
    all: (sql, params = []) => db.getAllAsync(sql, params),
    get: async (sql, params = []) => (await db.getFirstAsync(sql, params)) ?? null,
    // On this same connection, because the task runs its statements through this driver.
    // (`withExclusiveTransactionAsync` would hand the task a second connection and leave these
    // statements waiting on its lock.) The repository runs migrations before anything else, so
    // nothing interleaves with them.
    transaction: (task) => db.withTransactionAsync(task),
  }
}

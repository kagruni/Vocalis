/** A value SQLite can bind. */
export type SqlValue = string | number | null

/**
 * The few things the repository needs from a SQLite connection. The app backs it with
 * expo-sqlite; tests back it with Node's built-in SQLite, so the same SQL runs in both.
 */
export interface SqlDriver {
  /** Runs one or more statements with no parameters. */
  exec(sql: string): Promise<void>
  run(sql: string, params?: SqlValue[]): Promise<{ changes: number }>
  all<Row>(sql: string, params?: SqlValue[]): Promise<Row[]>
  get<Row>(sql: string, params?: SqlValue[]): Promise<Row | null>
  /** Runs `task` in a transaction, rolling back if it throws. */
  transaction(task: () => Promise<void>): Promise<void>
}

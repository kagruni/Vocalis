import { MIGRATIONS } from '@undertone/core/db'

/**
 * The shared schema without full-text search, which expo-sqlite's WebAssembly build doesn't
 * include. The phone builds have it (`enableFTS` in app.config.ts). Only meeting search uses it.
 */
export const WEB_MIGRATIONS = MIGRATIONS.map((sql) =>
  sql.replace(/CREATE VIRTUAL TABLE (\w+) USING fts5 \(([^)]*)\);/g, (_match, table: string, columns: string) =>
    `CREATE TABLE ${table} (${columns.replace(/\s+UNINDEXED/g, '')});`,
  ),
)

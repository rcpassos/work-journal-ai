import type { Database } from '../journal'

// Not imported: Vite refuses to bundle these for a test that runs in jsdom.
const { readdirSync, readFileSync } = process.getBuiltinModule('node:fs')
const { join } = process.getBuiltinModule('node:path')
const { DatabaseSync } = process.getBuiltinModule('node:sqlite')

const MIGRATIONS = join(import.meta.dirname, '../../../src-tauri/migrations')

/** An empty journal in memory, with the schema the app itself migrates to. */
export function openTestDatabase(): Database {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA foreign_keys = ON')
  for (const file of readdirSync(MIGRATIONS).sort()) {
    sqlite.exec(readFileSync(join(MIGRATIONS, file), 'utf8'))
  }
  return {
    select: async <Row>(sql: string, params: unknown[]) =>
      sqlite.prepare(sql).all(...(params as string[])) as Row[],
    async write(statements) {
      sqlite.exec('BEGIN')
      try {
        for (const { sql, params } of statements) sqlite.prepare(sql).run(...params)
        sqlite.exec('COMMIT')
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
  }
}

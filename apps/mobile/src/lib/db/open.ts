import * as SQLite from 'expo-sqlite'
import { randomUUID } from 'expo-crypto'
import { sharedDirectory } from '../paths'
import { expoDriver } from './expoDriver'
import { Repository } from './repository'

const DATABASE_NAME = 'undertone.db'

/** Opens the app's database, in the shared container on iOS so the keyboard can find it. */
export async function openRepository(): Promise<Repository> {
  const directory = sharedDirectory()
  const db = await SQLite.openDatabaseAsync(DATABASE_NAME, {}, directory?.uri)
  // Rollback journal, not WAL: a WAL connection holds a lock on its -shm file for as long as it is
  // open, and iOS kills a suspended app holding a file lock in a shared container (0xdead10cc).
  // A rollback journal locks only during a transaction, and the keyboard can read the file
  // without write access to a -shm. This also converts a database an earlier build left in WAL.
  await db.execAsync('PRAGMA journal_mode = DELETE')
  // Deleted and overwritten rows (forgetting History text) are zeroed, not left in free pages.
  await db.execAsync('PRAGMA secure_delete = ON')
  return Repository.open(expoDriver(db), { newId: randomUUID })
}

import * as SQLite from 'expo-sqlite'
import { randomUUID } from 'expo-crypto'
import { expoDriver } from './expoDriver'
import { Repository } from './repository'
import { WEB_MIGRATIONS } from './webSchema'

/** The web preview keeps its database in the browser (expo-sqlite's WebAssembly build). */
export async function openRepository(): Promise<Repository> {
  const db = await SQLite.openDatabaseAsync('undertone.db')
  return Repository.open(expoDriver(db), { newId: randomUUID, migrations: WEB_MIGRATIONS })
}

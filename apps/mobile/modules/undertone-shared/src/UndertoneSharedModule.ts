import { NativeModule, requireOptionalNativeModule } from 'expo'
import type { SharedFileInfo, UndertoneSharedApi, UndertoneSharedEvents } from './UndertoneShared.types'

declare class UndertoneSharedModule extends NativeModule<UndertoneSharedEvents> implements UndertoneSharedApi {
  containerPath(): string | null
  readText(relativePath: string): string | null
  readBytes(relativePath: string): Uint8Array | null
  writeText(relativePath: string, contents: string): void
  remove(relativePath: string): void
  list(relativePath: string): SharedFileInfo[]
  post(name: string): void
  observe(names: string[]): void
  getSecret(account: string): string | null
  setSecret(account: string, value: string | null): void
}

const native = requireOptionalNativeModule<UndertoneSharedModule>('UndertoneShared')

/** False on Android, on the web, and in a build without the module. */
export const isAvailable = native !== null

export default native

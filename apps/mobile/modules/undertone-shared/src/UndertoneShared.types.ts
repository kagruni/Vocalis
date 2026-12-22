export interface SharedFileInfo {
  name: string
  /** Epoch milliseconds. */
  modifiedAt: number
  size: number
}

export type UndertoneSharedEvents = {
  /** A Darwin notification this app asked to hear (`observe`) was posted. */
  onNotification(event: { name: string }): void
}

export interface UndertoneSharedApi {
  /** The App Group container's path, or `null` when the build lacks the App Group. */
  containerPath(): string | null
  /** UTF-8 contents of a file in the container, or `null` if it does not exist. */
  readText(relativePath: string): string | null
  /** Raw bytes of a file in the container, or `null`. */
  readBytes(relativePath: string): Uint8Array | null
  /** Writes through a temporary file and a rename, so the keyboard never reads half a file. */
  writeText(relativePath: string, contents: string): void
  /** Deletes a file; nothing happens if it is missing. */
  remove(relativePath: string): void
  /** Files directly inside a folder of the container (none if it is missing). */
  list(relativePath: string): SharedFileInfo[]
  /** Posts a Darwin notification. */
  post(name: string): void
  /** Starts delivering `onNotification` for these names (in addition to earlier ones). */
  observe(names: string[]): void
  /** An API key from the shared Keychain group, or `null`. */
  getSecret(account: string): string | null
  /** Saves an API key to the shared Keychain group; `null` or blank deletes it. */
  setSecret(account: string, value: string | null): void
}

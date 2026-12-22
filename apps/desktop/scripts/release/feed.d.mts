export declare const ROOT: string
export declare const CHANNELS: readonly string[]
export declare function releaseKey(version: string, file: string): string
export declare function channelKey(channel: string, file: string): string
export declare function installerKey(arch: 'arm64' | 'x64'): string
export declare function channelFeed(yml: string, version: string): string
export declare function versionOf(yml: string): string | null
export declare function withReleaseNotes(yml: string, notes: string): string
export declare function requiredFiles(version: string): string[]
export declare function withFileEntry(yml: string, file: string, sha512: string, size: number): string

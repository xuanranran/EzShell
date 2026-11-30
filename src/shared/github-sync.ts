export type GitHubSyncConflict = { key: string; label: string }
export type GitHubSyncView = {
  configured: boolean; clientId: string; appSlug: string
  phase: 'signedOut' | 'authorizing' | 'locked' | 'ready' | 'syncing' | 'conflict' | 'setup' | 'error'
  login?: string; repository?: string; repositoryUrl?: string; lastSync?: number; automatic: boolean; automaticPaused?: boolean; unlocked: boolean
  authMethod?: 'device' | 'token'; avatarUrl?: string
  device?: { code: string; url: string; expires: number }; error?: string; conflicts?: GitHubSyncConflict[]
}
export type GitHubSyncResolution = 'local' | 'remote'
// Local shell, download paths and external-editor paths belong to each device.
export const syncPreferenceKeys = ['terminal-theme', 'font-size', 'terminal-middle', 'terminal-right',
  'command-return-focus', 'command-completion', 'command-clear-after-send', 'remote-file-open', 'remote-file-editor',
  'recent-connections', 'column-widths:remote-files', 'column-widths:network', 'column-widths:processes', 'column-widths:route-trace'] as const
export type SyncPreferences = Record<string, string>
export const isSyncPreference = (key: string) => (syncPreferenceKeys as readonly string[]).includes(key) || (key.startsWith('column-widths:routes:') && key.length < 256)

export type LauncherStatus = { text: string; isError: boolean; isBusy: boolean }

declare module 'claude-code' {
  interface PluginState {
    'unity-launcher': { status: Shaped<LauncherStatus> }
  }
}

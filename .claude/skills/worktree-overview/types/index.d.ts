export type WorktreeRow = {
  path: string
  name: string
  branch: string
  changes: number
  lastCommit: string
  unity: string
  // 要約の対象になる差分の指紋。変われば新しい差分がある
  diffKey: string
}

export type Overview = { rows: WorktreeRow[]; updatedAt: string; error: string | null }

// 1 つの枠に描画する項目
export type CellView = 'all' | 'changes' | 'commit' | 'unity'

// 起動・終了ボタンを押した結果
export type UnityAction = { text: string; isError: boolean; isBusy: boolean }

// 「変更差分の要約」ボタンで作った要約
export type DiffSummary = { text: string; isError: boolean; isBusy: boolean; diffKey?: string }

declare module 'claude-code' {
  interface PluginState {
    // views はワークツリーのパスごとに選んだ項目（未選択は 'all'）
    'worktree-overview': {
      overview: Shaped<Overview>
      views: Record<string, CellView>
      actions: Record<string, UnityAction>
      summaries: Record<string, DiffSummary>
    }
  }
}

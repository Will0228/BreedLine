// git status の 1 ファイル。mark は「変更」「新規」などの短い表示
export type ChangedFile = { mark: string; path: string }

export type WorktreeRow = {
  path: string
  name: string
  branch: string
  changes: number
  lastCommit: string
  unity: string
  // 要約の対象になる差分の指紋。変われば新しい差分がある
  diffKey: string
  files: ChangedFile[]
}

export type Overview = { rows: WorktreeRow[]; updatedAt: string; error: string | null }

// 1 つの枠に描画する項目
export type CellView = 'all' | 'changes' | 'commit' | 'unity'

// 各セッションが $.store に書く、自分の Claude の作業状態
export type ClaudeActivity = {
  cwd: string
  isBusy: boolean
  // 作業を始めた時刻、または終えた時刻（ミリ秒）
  since: number
  // 依頼の冒頭
  prompt: string
  // 最後に書き込んだ時刻。止まっていれば、そのセッションは落ちている
  heartbeat: number
  // 人の返事（ツールの許可、質問への回答、プランの承認）を待っている
  isWaiting?: boolean
}

// 📝 の枠のタブ
export type ChangesTab = 'summary' | 'assets'

// 起動・終了ボタンを押した結果
export type UnityAction = { text: string; isError: boolean; isBusy: boolean }

// 「変更差分を要約させる」ボタンで作った要約
export type DiffSummary = { text: string; isError: boolean; isBusy: boolean; diffKey?: string }

// Unity ランチャーの状態表示
export type LauncherStatus = { text: string; isError: boolean; isBusy: boolean }

// イラスト作成のキャンバスに載せられる図形
export type IllustrationShape = 'circle' | 'square' | 'triangle'

// キャンバスに載せた図形。x, y は図形の中心、w, h は回転する前の幅と高さ、
// angle は中心を軸にした時計回りの角度（0 以上 360 未満）
export type IllustrationItem = { id: number; shape: IllustrationShape; x: number; y: number; w: number; h: number; angle: number }

// VS Code のキャンバスに出している内容と、それを反映した時刻（ミリ秒）
export type IllustrationShown = { items: IllustrationItem[]; at: number }

// 図形を描くブラウザのページの状態。text は open なら URL、error なら理由
export type IllustrationEditor = { status: 'closed' | 'open' | 'error'; text: string }

declare module 'claude-code' {
  interface PluginState {
    // views はワークツリーのパスごとに選んだ項目（未選択は 'all'）
    'worktree-overview': {
      overview: Shaped<Overview>
      views: Record<string, CellView>
      actions: Record<string, UnityAction>
      summaries: Record<string, DiffSummary>
      // ワークツリーのパスごとに選んだタブ（未選択は 'summary'）
      tabs: Record<string, ChangesTab>
      // 【アセット毎】の一覧で、ワークツリーのパスごとに先頭に表示している行
      scrolls: Record<string, number>
      // 正規化したワークツリーのパスごとの、そこで開いているセッションの状態
      claude: Record<string, ClaudeActivity[]>
      // 正規化したワークツリーのパスごとの、Claude の会話ログの最終更新時刻（ミリ秒）
      claudeLogs: Record<string, number>
      // ターミナルで「指示待ち」を点滅させるための表示・非表示
      blink: boolean
      // 一覧を自動で更新する間隔（ミリ秒）。0 は自動更新しない
      refreshMs: number
      launcherStatus: Shaped<LauncherStatus>
      // イラスト作成のキャンバスに載せた図形（載せた順）
      illustrationItems: IllustrationItem[]
      illustrationShown: IllustrationShown
      illustrationEditor: IllustrationEditor
    }
  }
}

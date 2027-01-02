import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type {
  CellView,
  ChangedFile,
  ChangesTab,
  ClaudeActivity,
  DiffSummary,
  Overview,
  UnityAction,
  WorktreeRow,
} from '../types'
import { COMPOSER_PANE, COMPOSER_TITLE, registerComposer, startComposer } from './composer'
import { ILLUSTRATION_PANE, ILLUSTRATION_TITLE, PUBLISH_MS, publishCanvas, registerIllustration, resumeIllustration } from './illustration'

const PANE = 'worktree-overview'
const TITLE = 'ワークツリー一覧'
const PANE_TABS = [
  { id: PANE, title: TITLE },
  { id: ILLUSTRATION_PANE, title: ILLUSTRATION_TITLE },
  { id: COMPOSER_PANE, title: COMPOSER_TITLE },
]
// 一覧を自動で更新する間隔の候補。0 は自動更新しない
const INTERVALS: { ms: number; label: string }[] = [
  { ms: 10_000, label: '10秒ごと' },
  { ms: 30_000, label: '30秒ごと' },
  { ms: 60_000, label: '1分ごと' },
  { ms: 5 * 60_000, label: '5分ごと' },
  { ms: 10 * 60_000, label: '10分ごと' },
  { ms: 0, label: '自動更新しない' },
]
const DEFAULT_REFRESH_MS = 30_000
// 選んだ間隔は $.store に残し、次のセッションでも使う
const REFRESH_KEY = 'settings:refreshMs'
const refreshMs = atom({ plugin: 'worktree-overview', key: 'refreshMs' } as const, DEFAULT_REFRESH_MS)
const INTERVAL_OPTIONS = INTERVALS.map(i => ({ value: String(i.ms), label: i.label }))
// 選択欄の幅（文字数）。「自動更新しない」と ▼ が収まる最低限
const INTERVAL_WIDTH = 17
// 1 ワークツリーの枠に最低限必要な行数（外枠の線 2 行 + 見出しの枠 3 行 + ボタンの列 4 行）
const MIN_ROW_HEIGHT = 9

// Unity の GridLayout のように並べる。4 つなら 2 × 2、5〜6 つなら 3 列 × 2 行
const gridOf = (count: number) => {
  const columns = Math.max(1, Math.ceil(Math.sqrt(count)))

  return { columns, rows: Math.max(1, Math.ceil(count / columns)) }
}

const chunk = <T,>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size))

const overview = atom(
  { plugin: 'worktree-overview', key: 'overview' } as const,
  { rows: [], updatedAt: '', error: null },
  { shape: 'overview-3' },
)

// 枠の右端に縦に並べるボタン。1 つの枠につき 1 つだけ選ぶ
const VIEWS: { view: CellView; icon: string; label: string }[] = [
  { view: 'all', icon: '📋', label: 'すべて' },
  { view: 'changes', icon: '📝', label: '変更' },
  { view: 'commit', icon: '🕘', label: 'コミット' },
  { view: 'unity', icon: '🎮', label: 'Unity' },
]
const LEGEND = VIEWS.map(v => `${v.icon} ${v.label}`).join('  ')

const views = atom({ plugin: 'worktree-overview', key: 'views' } as const, {})

// 📝 の枠でフォルダ名の下に並べるタブ
const TABS: { tab: ChangesTab; label: string }[] = [
  { tab: 'summary', label: '☰ 要約' },
  { tab: 'assets', label: '☰ アセット毎' },
]
const tabs = atom({ plugin: 'worktree-overview', key: 'tabs' } as const, {})
const scrolls = atom({ plugin: 'worktree-overview', key: 'scrolls' } as const, {})

const STATUS_MARK: Record<string, string> = { M: '変更', A: '追加', D: '削除', R: '改名', C: '複製', U: '競合', '?': '新規' }

// git status --porcelain の 1 行を、表示用の印とパスにする。改名は新しいパスを使う
const parseStatusLine = (line: string): ChangedFile => {
  const code = line.slice(0, 2)
  const path = line.slice(3).split(' -> ').pop() ?? ''
  const letter = [...code].find(c => c !== ' ') ?? '?'

  return { mark: STATUS_MARK[letter] ?? letter, path }
}

// 【アセット毎】の一覧の 1 行。見出しかファイル
type AssetLine = { key: string; heading?: string; file?: ChangedFile }

// 一旦 C# スクリプト（.cs）とそれ以外に分ける。.cs.meta は「それ以外」
const assetLines = (files: ChangedFile[]): AssetLine[] => {
  const scripts = files.filter(f => f.path.toLowerCase().endsWith('.cs'))
  const others = files.filter(f => !f.path.toLowerCase().endsWith('.cs'))
  const group = (name: string, list: ChangedFile[]): AssetLine[] =>
    list.length === 0
      ? []
      : [{ key: `h:${name}`, heading: `${name}（${list.length}）` }, ...list.map(f => ({ key: `f:${f.path}`, file: f }))]

  return [...group('C# スクリプト', scripts), ...group('それ以外', others)]
}

const actions = atom({ plugin: 'worktree-overview', key: 'actions' } as const, {})

type UnityCommand = 'open' | 'close'

// close は保存せずに終了するので、未保存のシーンがあるときは閉じない --if-saved を必ず付ける
const UNITY_COMMANDS: Record<UnityCommand, { argv: (path: string) => string[]; running: string; done: string; failed: string }> = {
  open: {
    argv: path => ['unity', 'open', path, '--non-interactive', '--no-banner'],
    running: '起動を指示中…',
    done: '起動を指示しました',
    failed: '起動できませんでした',
  },
  close: {
    argv: path => ['unity', 'close', path, '--if-saved', '--non-interactive', '--no-banner'],
    running: '終了中…',
    done: '終了しました',
    failed: '閉じられませんでした',
  },
}

const TRANSLATE_PROMPT = `次の Unity CLI のエラーメッセージを、自然な日本語に翻訳してください。
- コマンド名・オプション名（--xxx）・ファイルパス・製品名は原文のまま残す
- 説明や前置きは書かず、訳文だけを 1 段落で返す`

// CLI の表示言語を日本語にしても引数のエラーなどは英語のままなので、ここで訳す。
// 訳せなかったときは原文を返し、エラーの中身が失われないようにする
async function toJapanese($: EngineInterface, message: string) {
  try {
    const answer = await $.model.complete({
      model: 'haiku',
      prompt: `${TRANSLATE_PROMPT}\n\n${message}`,
      maxTokens: 500,
      timeoutMs: 20_000,
    })

    return (answer.isAnswered && answer.text.trim()) || message
  } catch {
    return message
  }
}

// 指定した PID のアプリを前面に出す（macOS）。権限の許可ダイアログが出ない方法を使う
const ACTIVATE_SCRIPT = `function run(argv) {
  ObjC.import('AppKit')
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(argv[0]))
  const options = $.NSApplicationActivateAllWindows | $.NSApplicationActivateIgnoringOtherApps
  if (app.isNil() || !app.activateWithOptions(options)) {
    throw new Error('Unity を前面に表示できません')
  }
}`

type Editor = { pid: string; app: string; projectPath: string }

// 起動中の Unity エディタを、プロセスの引数の -projectPath から調べる（macOS）。
// -batchMode のプロセス（アセットの取り込み用など）は画面が無いので除く。
// ps が使えない環境では空を返し、今まで通り起動を指示する
async function listEditors($: EngineInterface): Promise<Editor[]> {
  try {
    const ran = await $.process.run(['ps', '-axww', '-o', 'pid=,command='])

    return ran.stdout.split('\n').flatMap(line => {
      const found = /^\s*(\d+)\s+(\/.*?\.app)\/Contents\/MacOS\/Unity\s+(.*)$/.exec(line)
      const [, pid = '', app = '', args = ''] = found ?? []
      // パスに空白があっても取れるように、次の「 -オプション」の手前までを読む
      const projectPath = /(?:^|\s)-projectpath\s+(.*?)(?=\s+-[a-z]|\s*$)/i.exec(args)?.[1]

      return projectPath && !/(?:^|\s)-batchmode(?:\s|$)/i.test(args) ? [{ pid, app, projectPath }] : []
    })
  } catch {
    return []
  }
}

// そのワークツリーの Unity が起動していれば、起動の代わりに前面に表示する操作を返す
async function findShowAction($: EngineInterface, path: string) {
  const editors = await listEditors($)
  const editor = editors.find(e => normalize(e.projectPath) === normalize(path))
  if (!editor) {
    return undefined
  }

  return {
    // 1 つだけなら open で Dock のアイコンを押したのと同じになる（最小化した画面も戻る）。
    // 複数あると open はどれが出るか選べないので、PID で指定する
    argv: editors.length === 1 ? ['open', editor.app] : ['osascript', '-l', 'JavaScript', '-e', ACTIVATE_SCRIPT, editor.pid],
    running: '表示中…',
    done: '表示しました',
    failed: '表示できませんでした',
  }
}

async function runUnity($: EngineInterface, command: UnityCommand, path: string) {
  if ((await read($, actions))[path]?.isBusy) {
    return
  }
  const set = (action: UnityAction) => update($, actions, old => ({ ...old, [path]: action }))
  await set({ text: '確認中…', isError: false, isBusy: true })
  const show = command === 'open' ? await findShowAction($, path) : undefined
  const { running, done, failed } = show ?? UNITY_COMMANDS[command]
  const argv = show?.argv ?? UNITY_COMMANDS[command].argv(path)
  await set({ text: running, isError: false, isBusy: true })

  let detail = ''
  let isError = false
  try {
    const ran = await $.process.run(argv, { timeoutMs: 60_000 })
    isError = ran.exitCode !== 0
    // 「Agent skill: …」は CLI が AI 向けに添える案内で、エラーの内容ではない
    detail = (ran.stderr || ran.stdout)
      .trim()
      .split(/\r?\n/)
      .filter(line => !line.startsWith('Agent skill:'))
      .slice(-3)
      .join(' ')
  } catch (error) {
    isError = true
    detail = String(error)
  }

  if (isError && detail) {
    await set({ text: 'エラーを翻訳中…', isError: false, isBusy: true })
    detail = await toJapanese($, detail)
  }

  await set({ text: isError ? `${failed}: ${detail}` : done, isError, isBusy: false })
  if (isError) {
    $.ui.toast(`Unity を${failed}: ${detail}`)
  }
  await refresh($)
}

const summaries = atom({ plugin: 'worktree-overview', key: 'summaries' } as const, {})

// モデルに渡す差分の上限。Unity のシーンなど巨大な YAML の差分で膨らまないように切る
const MAX_DIFF_CHARS = 40_000

const SUMMARY_PROMPT = `次の git の差分を、日本語で簡潔に要約してください。
- 何のための変更かが分かるように、箇条書き 3 行以内（1 行 40 文字程度まで）
- 前置きや見出しは書かず、箇条書きだけを返す
- Unity のシーンやアセットの YAML は「何が増えた・変わったか」だけ触れる`

// collectDiff で集めた差分を要約する
async function summarize($: EngineInterface, path: string) {
  if ((await read($, summaries))[path]?.isBusy) {
    return
  }
  const set = (summary: DiffSummary) => update($, summaries, old => ({ ...old, [path]: summary }))
  await set({ text: '要約中…', isError: false, isBusy: true })

  try {
    const { subject, body, key } = await collectDiff($, path)
    const isCut = body.length > MAX_DIFF_CHARS
    const prompt = `${SUMMARY_PROMPT}\n\n対象: ${subject}${isCut ? '（長いため途中まで）' : ''}\n\n${body.slice(0, MAX_DIFF_CHARS)}`

    const answer = await $.model.complete({ model: 'sonnet', prompt, effort: 'medium', maxTokens: 2_000, timeoutMs: 120_000 })
    if (!answer.isAnswered) {
      throw new Error(answer.reason === 'api-error' ? `API エラー (${answer.status})` : answer.reason)
    }
    // 一覧の指紋も要約した時点のものに合わせ、直後にボタンが押せる状態に見えないようにする
    await update($, overview, old => ({
      ...old,
      rows: old.rows.map(r => (r.path === path ? { ...r, diffKey: key } : r)),
    }))
    await set({ text: `${subject}:\n${answer.text.trim()}`, isError: false, isBusy: false, diffKey: key })
  } catch (error) {
    await set({ text: `要約できませんでした: ${String(error)}`, isError: true, isBusy: false })
  }
}

type Worktree = { path: string; branch: string }

const parseWorktrees = (porcelain: string): Worktree[] =>
  porcelain
    .split(/\r?\n\r?\n/)
    .map(block => {
      const lines = block.split(/\r?\n/)
      const path = lines.find(l => l.startsWith('worktree '))?.slice('worktree '.length) ?? ''
      const ref = lines.find(l => l.startsWith('branch '))?.slice('branch '.length)
      const branch = ref ? ref.replace(/^refs\/heads\//, '') : lines.includes('detached') ? '(detached)' : '?'

      return { path, branch }
    })
    .filter(w => w.path !== '')

const normalize = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

const UNITY_LABEL: Record<string, string> = { ready: '起動中', playing: 'プレイ中', compiling: 'コンパイル中' }

// 同じ内容なら同じ値になる短い指紋（FNV-1a）
const hash = (text: string) => {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  }

  return `${text.length}:${(h >>> 0).toString(16)}`
}

// 要約の対象を集める。未コミットの変更（ステージ済み + 未ステージ + 未追跡ファイル名）、
// 変更が無ければ最後のコミットの中身
async function collectDiff($: EngineInterface, path: string) {
  const [diff, status] = await Promise.all([
    $.process.run(['git', '-C', path, 'diff', 'HEAD', '--stat', '--patch']),
    $.process.run(['git', '-C', path, 'status', '--porcelain']),
  ])
  const untracked = status.stdout
    .split(/\r?\n/)
    .filter(l => l.startsWith('?? '))
    .map(l => l.slice(3))
  let subject = '未コミットの変更'
  let body = diff.stdout
  if (untracked.length > 0) {
    body += `\n未追跡の新しいファイル:\n${untracked.join('\n')}\n`
  }
  if (body.trim() === '') {
    const shown = await $.process.run(['git', '-C', path, 'show', '--stat', '--patch', 'HEAD'])
    subject = '最後のコミット'
    body = shown.stdout
  }

  return { subject, body, key: hash(body) }
}

let inFlight: Promise<void> | null = null

// 更新中にもう一度呼ばれたら、新しく始めずに実行中の更新の完了を待つ
function refresh($: EngineInterface): Promise<void> {
  inFlight ??= load($).finally(() => {
    inFlight = null
  })

  return inFlight
}

let refreshTimer: Timer | undefined

// 今のタイマーを止め、新しい間隔でかけ直す。0 なら止めたままにする
function startRefresh($: EngineInterface, ms: number) {
  refreshTimer?.cancel()
  refreshTimer = ms > 0 ? $.clock.every(ms, () => void refresh($)) : undefined
}

async function chooseInterval($: EngineInterface, ms: number) {
  await update($, refreshMs, () => ms)
  startRefresh($, ms)
  await $.store.set(REFRESH_KEY, ms)
}

async function load($: EngineInterface) {
  try {
    const listed = await $.process.run(['git', 'worktree', 'list', '--porcelain'])
    if (listed.exitCode !== 0) {
      throw new Error(listed.stderr.trim() || 'git worktree list が失敗しました')
    }
    const worktrees = parseWorktrees(listed.stdout)

    const editors = new Map<string, string>()
    try {
      const status = await $.process.run(['unity', 'status', '--json', '--no-banner'], { timeoutMs: 15_000 })
      const parsed = JSON.parse(status.stdout) as { data?: { instances?: { projectPath?: string; state?: string }[] } }
      for (const one of parsed.data?.instances ?? []) {
        if (one.projectPath) {
          editors.set(normalize(one.projectPath), one.state ?? '?')
        }
      }
    } catch {
      // Unity CLI が無くても git の情報は出す
    }

    const rows: WorktreeRow[] = await Promise.all(
      worktrees.map(async w => {
        const [status, log, diff] = await Promise.all([
          // 日本語のパスを \343... のように崩さず、新しいフォルダの中身も 1 ファイルずつ出す
          $.process.run(['git', '-c', 'core.quotepath=false', '-C', w.path, 'status', '--porcelain', '-uall']),
          $.process.run(['git', '-C', w.path, 'log', '-1', '--format=%h %s (%cr)']),
          collectDiff($, w.path),
        ])
        const state = editors.get(normalize(w.path))

        return {
          path: w.path,
          name: w.path.replace(/\\/g, '/').split('/').pop() ?? w.path,
          branch: w.branch,
          changes: status.stdout.split(/\r?\n/).filter(l => l.trim() !== '').length,
          files: status.stdout
            .split(/\r?\n/)
            .filter(l => l.trim() !== '')
            .map(parseStatusLine),
          lastCommit: log.stdout.trim(),
          unity: state ? (UNITY_LABEL[state] ?? state) : '停止',
          diffKey: diff.key,
        }
      }),
    )
    const now = new Date(await $.clock.now())
    const updatedAt = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`
    await update($, overview, () => ({ rows, updatedAt, error: null }))
  } catch (error) {
    await update($, overview, old => ({ ...old, error: String(error) }))
  }
}

// ── 各ワークツリーの Claude の作業状態 ──
// 他のセッションを直接見る手段は無いので、各セッションが自分の状態を
// セッション間で共有される $.store に書き、パネルはそれを読む
const ACTIVITY_PREFIX = 'activity:'
const ACTIVITY_POLL_MS = 5_000
// 生きているセッションはこの間隔で heartbeat を書く
const HEARTBEAT_MS = 60_000
// heartbeat がこれより古ければ、そのセッションは落ちたとみなす
const STALE_MS = 3 * 60_000
// これより古い記録は掃除する
const FORGET_MS = 24 * 60 * 60_000

const claude = atom({ plugin: 'worktree-overview', key: 'claude' } as const, {})

// 人の返事を待っている間ずっと止まるツール。呼ばれてから返るまでを「指示待ち」とする
const ASKING_TOOLS = ['AskUserQuestion', 'ExitPlanMode']

// 「指示待ち」の点滅。VS Code などは SVG の CSS アニメーションで点滅させ、mod は何もしない。
// SVG を描けないターミナルだけ、誰かが指示待ちの間 1 秒ごとに描き直す
const BLINK_MS = 1_000
const blink = atom({ plugin: 'worktree-overview', key: 'blink' } as const, true)
const WAITING_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="60" height="18">
<style>@keyframes b{50%{opacity:0}}text{animation:b 1s steps(1) infinite}</style>
<text x="0" y="14" fill="#ff3b3b" font-weight="bold" font-size="13" font-family="sans-serif">指示待ち</text>
</svg>`

// 同期（$.store）が届かなくても動きを拾えるよう、1 分に 1 回、各ワークツリーの
// 会話ログ（~/.claude/projects/<フォルダ名を変換したもの>/*.jsonl）の更新時刻を見る。
// フォルダを 1 つずつ一覧するだけなので軽い
const LOG_CHECK_MS = 60_000
// ログがこの時間内に更新されていれば、Claude が動いているとみなす
const LOG_ACTIVE_MS = 2 * 60_000

const claudeLogs = atom({ plugin: 'worktree-overview', key: 'claudeLogs' } as const, {})

// Claude Code は会話ログのフォルダ名に、作業フォルダのパスの英数字以外を - にしたものを使う
const projectDirName = (path: string) => path.replace(/[^A-Za-z0-9]/g, '-')

async function checkLogs($: EngineInterface) {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  if (!home) {
    return
  }
  const rows = (await read($, overview)).rows
  const found: Record<string, number> = {}
  await Promise.all(
    rows.map(async row => {
      try {
        const entries = await $.fs.list(`${home}/.claude/projects/${projectDirName(row.path)}`)
        const newest = Math.max(0, ...entries.filter(f => f.kind === 'file' && f.name.endsWith('.jsonl')).map(f => f.mtimeMs))
        if (newest > 0) {
          found[normalize(row.path)] = newest
        }
      } catch {
        // そのワークツリーで Claude を開いたことが無ければフォルダが無い
      }
    }),
  )
  await update($, claudeLogs, () => found)
}

// このセッション自身の記録（再読み込みで消えるが、session.start がまた入れ直す）
let self: { key: string; activity: ClaudeActivity } | null = null

async function writeSelf($: EngineInterface, change: Partial<ClaudeActivity>) {
  if (!self) {
    return
  }
  self.activity = { ...self.activity, ...change, heartbeat: await $.clock.now() }
  await $.store.set(self.key, self.activity)
}

async function pollActivity($: EngineInterface) {
  const now = await $.clock.now()
  const byPath: Record<string, ClaudeActivity[]> = {}
  for (const key of await $.store.keys()) {
    if (!key.startsWith(ACTIVITY_PREFIX)) {
      continue
    }
    const one = (await $.store.get(key)) as ClaudeActivity | undefined
    if (!one || now - one.heartbeat > FORGET_MS) {
      await $.store.delete(key)
      continue
    }
    ;(byPath[normalize(one.cwd)] ??= []).push(one)
  }
  await update($, claude, () => byPath)
}

const ago = (ms: number) => {
  const minutes = Math.floor(ms / 60_000)

  return minutes < 1 ? '1 分未満' : minutes < 60 ? `${minutes} 分` : `${Math.floor(minutes / 60)} 時間`
}

// 1 つのワークツリーの表示。複数のセッションがあれば、作業中のものを優先する。
// 同期の記録が無い・止まっているのに会話ログが最近更新されていれば、動いている可能性として出す
const describeClaude = (list: ClaudeActivity[] | undefined, logAt: number | undefined, now: number) => {
  const synced = describeSynced(list, now)
  const isLogActive = logAt !== undefined && now - logAt <= LOG_ACTIVE_MS
  if (synced.isWaiting) {
    return { ...synced, isWorking: true }
  }
  if (synced.isUnknown && isLogActive) {
    return {
      text: `🤖 Claude: 作業中の可能性（同期なし・ログ ${ago(now - logAt)}前に更新）`,
      prompt: '',
      color: 'warning' as const,
      isWorking: true,
      isWaiting: false,
    }
  }

  return { ...synced, isWorking: synced.isBusy }
}

const describeSynced = (list: ClaudeActivity[] | undefined, now: number) => {
  const alive = (list ?? []).filter(a => now - a.heartbeat <= STALE_MS)
  const waiting = alive.find(a => a.isWaiting)
  if (waiting) {
    return { text: '🤖 Claude: 指示待ち', prompt: waiting.prompt, color: 'error' as const, isUnknown: false, isBusy: true, isWaiting: true }
  }
  const busy = alive.filter(a => a.isBusy).sort((a, b) => a.since - b.since)[0]
  if (busy) {
    return { text: `🤖 Claude: 作業中（${ago(now - busy.since)}）`, prompt: busy.prompt, color: 'success' as const, isUnknown: false, isBusy: true, isWaiting: false }
  }
  const last = [...alive].sort((a, b) => b.since - a.since)[0]
  if (last) {
    return { text: `🤖 Claude: 待機中（${ago(now - last.since)}前に完了）`, prompt: '', color: undefined, isUnknown: false, isBusy: false, isWaiting: false }
  }
  if ((list ?? []).length > 0) {
    return { text: '🤖 Claude: 不明（応答なし）', prompt: '', color: 'warning' as const, isUnknown: true, isBusy: false, isWaiting: false }
  }

  return { text: '🤖 Claude: なし', prompt: '', color: undefined, isUnknown: true, isBusy: false, isWaiting: false }
}

export const register: Register = on => {
  registerIllustration(on)
  registerComposer(on)

  on('session.start', async ($, e, next) => {
    // 開いた順にタブが「ワークツリー一覧」「イラスト作成」「文作成」と並ぶ。
    // VS Code は、表示中のパネルと別のプラグインのタブに「○○ plugin」と付けるので、パネルはすべてこのプラグインに置く
    await $.command.register({ name: 'worktrees', description: 'ワークツリー一覧のパネルを開く' })
    void $.ui.open({ id: PANE, title: TITLE })

    await $.command.register({ name: 'illustration', description: 'イラスト作成のパネルを開く' })
    await resumeIllustration($)
    await publishCanvas($)
    $.clock.every(PUBLISH_MS, () => void publishCanvas($))
    void $.ui.open({ id: ILLUSTRATION_PANE, title: ILLUSTRATION_TITLE })

    await startComposer($)

    void refresh($)
    const saved = await $.store.get(REFRESH_KEY)
    const ms = INTERVALS.some(i => i.ms === saved) ? (saved as number) : DEFAULT_REFRESH_MS
    await update($, refreshMs, () => ms)
    startRefresh($, ms)

    const now = await $.clock.now()
    self = {
      key: `${ACTIVITY_PREFIX}${await $.session.id()}`,
      activity: { cwd: e.cwd, isBusy: false, since: now, prompt: '', heartbeat: now },
    }
    await writeSelf($, {})
    void pollActivity($)
    $.clock.every(HEARTBEAT_MS, () => void writeSelf($, {}))
    $.clock.every(ACTIVITY_POLL_MS, () => void pollActivity($))
    void refresh($).then(() => checkLogs($))
    $.clock.every(LOG_CHECK_MS, () => void checkLogs($))
    $.clock.every(BLINK_MS, async () => {
      const now = await $.clock.now()
      const all = Object.values(await read($, claude)).flat()
      const isAnyWaiting = all.some(a => a.isWaiting && now - a.heartbeat <= STALE_MS)
      const shown = await read($, blink)
      // 誰も待っていなければ書かない（描き直しも起きない）
      if (isAnyWaiting || !shown) {
        await update($, blink, old => !isAnyWaiting || !old)
      }
    })

    return next(e)
  })

  // サブエージェントの開始・終了は数えない。メインの会話の作業だけを見る
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      await writeSelf($, { isBusy: true, since: await $.clock.now(), prompt: e.text.replace(/\s+/g, ' ').slice(0, 60) })
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      await writeSelf($, { isBusy: false, isWaiting: false, since: await $.clock.now() })
    }

    return next(e)
  })

  // ツールの許可: エンジンの判断が「聞く」なら、人の返事を待つ。サブエージェントの許可も人が答える。
  // mod 自身のファイル操作など（op 付き）は数えない
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    if (verdict.decision === 'ask' && e.op === undefined && !ASKING_TOOLS.includes(e.tool)) {
      await writeSelf($, { isWaiting: true })
    }

    return verdict
  })

  // 許可されて実際に動き出したら、待ちは終わり
  on('tool.run', async ($, e, next) => {
    if (self?.activity.isWaiting && !ASKING_TOOLS.includes(e.tool)) {
      await writeSelf($, { isWaiting: false })
    }

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const isAsking = ASKING_TOOLS.includes(e.tool)
    if (isAsking) {
      await writeSelf($, { isWaiting: true })
    }
    try {
      return await next(e)
    } finally {
      // 断られた・答えた・終わった、のどれでも待ちは終わり
      if (self?.activity.isWaiting) {
        await writeSelf($, { isWaiting: false })
      }
    }
  })

  on('turn.abort', async ($, e, next) => {
    if (self?.activity.isWaiting) {
      await writeSelf($, { isWaiting: false })
    }

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (self) {
      await $.store.delete(self.key)
      self = null
    }

    return next(e)
  })

  on('command.run', { command: 'worktrees' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    void refresh($)

    return { text: 'ワークツリー一覧を開きました。' }
  })

  on('ui.render', { plugin: 'worktree-overview', component: 'paneTabs' }, ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    // 開いているパネルを open し直しても前面に出ないので、閉じてから開く
    const show = async (id: string, title: string) => {
      await $.ui.close({ id })
      await $.ui.open({ id, title })
    }

    return (
      <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={1}>
        {PANE_TABS.map(({ id, title }) =>
          id === e.props.current ? (
            <Box key={`pane-tab:${id}`} borderStyle="round" borderColor="suggestion" paddingX={1}>
              <Text bold>{title}</Text>
            </Box>
          ) : (
            <Button key={`pane-tab:${id}`} dimColor onPress={() => show(id, title)}>
              {title}
            </Button>
          ),
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Select, Text } = $.ui.resolve(e)
    const now = await read($, overview)
    const selected = await read($, views)
    const results = await read($, actions)
    const summaryOf = await read($, summaries)
    const tabOf = await read($, tabs)
    const scrollOf = await read($, scrolls)
    const claudeOf = await read($, claude)
    const logOf = await read($, claudeLogs)
    // 点滅の状態をまだ書いていなければ表示する
    const isBlinkOn = (await read($, blink)) !== false
    // Svg を持たない描画先（ターミナル）もあるので、有るときだけ取り出す
    const table = $.ui.resolve(e)
    const Svg = 'Svg' in table ? table.Svg : undefined
    const clockNow = await $.clock.now()
    const currentMs = await read($, refreshMs)

    // マスの大きさは文字数の固定値で指定しない。VS Code などは文字数をそのまま
    // ピクセルに置き換えないので、固定値だとマスが重なる。
    // 横は「幅 0 から均等に伸びる」、縦は段ごとに均等に伸ばして分ける
    const bodyRows = e.props.scroll.bodyRows
    // 引いているのは、タブ・更新・凡例の 3 行と、エラーの行
    const listRows = bodyRows - 3 - (now.error ? 1 : 0)
    const grid = gridOf(now.rows.length)
    const cellHeight = Math.max(MIN_ROW_HEIGHT, Math.floor(listRows / grid.rows))

    return (
      <Box flexDirection="column" minHeight={bodyRows}>
        {/* ヘッダーのタブは VS Code 側が右半分に置き、幅が狭いと隠れる。位置を変えられないので、本文の左上にも並べる */}
        <Box key="pane-tabs" flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={1} flexShrink={0}>
          {await $.ui.render({ plugin: 'worktree-overview', component: 'paneTabs', props: { current: PANE } })}
        </Box>
        <Box gap="sm">
          <Text dimColor>{now.updatedAt ? `更新 ${now.updatedAt}` : '読み込み中…'}</Text>
          {/* VS Code では <select> になり、押すとその真下に一覧の上へ重なる縦のリストが開く。
              そのままだと行の空きいっぱいに伸びるので、いちばん長い候補が収まる幅に留める */}
          <Box width={e.surface === 'terminal' ? undefined : INTERVAL_WIDTH} flexShrink={0}>
            <Select
              key="interval"
              options={INTERVAL_OPTIONS}
              value={String(currentMs)}
              onSelect={value => void chooseInterval($, Number(value))}
            />
          </Box>
          <Button key="refresh" dimColor onPress={() => refresh($).then(() => checkLogs($))}>
            更新
          </Button>
        </Box>
        <Text dimColor wrap="truncate-end">{LEGEND}</Text>
        {now.error && <Text color="error">{now.error}</Text>}
        {chunk(now.rows, grid.columns).map(line => (
          <Box key={line.map(r => r.path).join("|")} flexDirection="row" flexGrow={1} alignItems="stretch" minHeight={MIN_ROW_HEIGHT}>
            {line.map(row => {
              const view = selected[row.path] ?? 'all'
              const shows = (item: CellView) => view === 'all' || view === item
              const result = results[row.path]
              const summary = summaryOf[row.path]
              const tab = tabOf[row.path] ?? 'summary'
              const activity = describeClaude(claudeOf[normalize(row.path)], logOf[normalize(row.path)], clockNow)

              // 一覧が枠に入りきらないときは ▲▼ で表示する範囲を送る。
              // パネルのスクロール（overflowY）はターミナル専用で 1 か所しか使えないため、自前で送る
              const renderAssets = (r: WorktreeRow) => {
                const lines = assetLines(r.files)
                if (lines.length === 0) {
                  return <Text dimColor>変更されたファイルはありません</Text>
                }
                // 外枠 2・見出しの枠 3・タブ 1・▲▼の行 1 を引いた残り
                const visible = Math.max(3, cellHeight - 7)
                const maxTop = Math.max(0, lines.length - visible)
                const top = Math.min(scrollOf[r.path] ?? 0, maxTop)
                const scrollTo = (next: number) =>
                  update($, scrolls, old => ({ ...old, [r.path]: Math.max(0, Math.min(maxTop, next)) }))

                return (
                  <Box flexDirection="column">
                    {lines.slice(top, top + visible).map(l =>
                      l.heading ? (
                        <Text key={l.key} bold color="suggestion" wrap="truncate-end">
                          {l.heading}
                        </Text>
                      ) : (
                        <Text key={l.key} wrap="truncate-end">
                          <Text dimColor>{l.file?.mark} </Text>
                          {l.file?.path}
                        </Text>
                      ),
                    )}
                    {maxTop > 0 && (
                      <Box flexDirection="row" gap="sm">
                        {top > 0 ? (
                          <Button key={`up:${r.path}`} plain onPress={() => scrollTo(top - visible + 1)}>
                            ▲
                          </Button>
                        ) : (
                          <Text dimColor>▲</Text>
                        )}
                        {top < maxTop ? (
                          <Button key={`down:${r.path}`} plain onPress={() => scrollTo(top + visible - 1)}>
                            ▼
                          </Button>
                        ) : (
                          <Text dimColor>▼</Text>
                        )}
                        <Text dimColor>
                          {top + 1}–{Math.min(top + visible, lines.length)} / {lines.length}
                        </Text>
                      </Box>
                    )}
                  </Box>
                )
              }

              return (
                <Box
                  key={row.path}
                  flexDirection="column"
                  borderStyle="round"
                  paddingX={1}
                  width={0}
                  flexGrow={1}
                  flexShrink={1}
                  minWidth={0}
                >
                  <Box gap="sm" borderStyle="single" borderColor="suggestion" paddingX={1} flexShrink={0}>
                    <Text bold wrap="truncate-end">{row.name}</Text>
                    <Text color="suggestion" wrap="truncate-end">{row.branch}</Text>
                    {activity.isWaiting ? (
                      <>
                        <Box flexGrow={1} />
                        {e.surface !== 'terminal' && Svg ? (
                          <Svg source={WAITING_SVG} alt="指示待ち" width={60} height={18} />
                        ) : (
                          <Text color="red" bold>
                            {isBlinkOn ? '指示待ち' : '        '}
                          </Text>
                        )}
                      </>
                    ) : (
                      activity.isWorking && (
                        <>
                          <Box flexGrow={1} />
                          <Text color="yellow" bold>
                            作業中
                          </Text>
                        </>
                      )
                    )}
                  </Box>
                  <Box flexDirection="row" flexWrap="nowrap" alignItems="flex-start" gap="sm">
                    <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0} overflow="hidden">
                      {view === 'changes' && (
                        <Box flexDirection="row" gap="xs" flexShrink={0}>
                          {TABS.map(t => (
                            <Button
                              key={`tab-${t.tab}:${row.path}`}
                              variant={tab === t.tab ? 'primary' : 'secondary'}
                              dimColor={tab !== t.tab}
                              onPress={() => update($, tabs, old => ({ ...old, [row.path]: t.tab }))}
                            >
                              {t.label}
                            </Button>
                          ))}
                        </Box>
                      )}
                      {view === 'changes' && tab === 'assets' && renderAssets(row)}
                      {shows('changes') && (view !== 'changes' || tab === 'summary') && row.changes === 0 && (
                        <Text dimColor wrap="truncate-end">変更なし</Text>
                      )}
                      {view === 'changes' && tab === 'summary' && (
                        <Box flexDirection="column" alignItems="flex-start">
                          {summary?.diffKey === row.diffKey ? (
                            <Text dimColor wrap="truncate-end">要約済み（差分が変わると押せます）</Text>
                          ) : (
                            <Button key={`summary:${row.path}`} onPress={() => summarize($, row.path)}>
                              変更差分を要約させる
                            </Button>
                          )}
                          {summary && (
                            <Text
                              color={summary.isError ? 'error' : undefined}
                              dimColor={summary.isBusy}
                              maxLines={Math.max(1, cellHeight - 7)}
                            >
                              {summary.text}
                            </Text>
                          )}
                        </Box>
                      )}
                      {shows('commit') && <Text dimColor wrap="truncate-end">{row.lastCommit}</Text>}
                      {view === 'all' &&
                        (() => {
                          const c = activity

                          return (
                            <>
                              <Text color={c.color} dimColor={!c.color} wrap="truncate-end">
                                {c.text}
                              </Text>
                              {c.prompt && <Text dimColor wrap="truncate-end">「{c.prompt}」</Text>}
                            </>
                          )
                        })()}
                      {shows('unity') && (
                        <Text dimColor={row.unity === '停止'} wrap="truncate-end">Unity: {row.unity}</Text>
                      )}
                      {view === 'unity' && (
                        <Box flexDirection="column" alignItems="flex-start">
                          <Button key={`open:${row.path}`} onPress={() => runUnity($, 'open', row.path)}>
                            Unityを起動する もしくは 表示する
                          </Button>
                          <Button key={`close:${row.path}`} onPress={() => runUnity($, 'close', row.path)}>
                            Unityを閉じる
                          </Button>
                          {result && (
                            <Text
                              color={result.isError ? 'error' : undefined}
                              dimColor={!result.isError}
                              wrap={result.isError ? 'wrap' : 'truncate-end'}
                              maxLines={Math.max(2, cellHeight - 8)}
                            >
                              {result.text}
                            </Text>
                          )}
                        </Box>
                      )}
                    </Box>
                    <Box flexDirection="column" alignItems="flex-end" flexShrink={0}>
                      {VIEWS.map(v => (
                        <Button
                          key={`${v.view}:${row.path}`}
                          label={v.icon}
                          variant={view === v.view ? 'primary' : 'secondary'}
                          onPress={() => update($, views, old => ({ ...old, [row.path]: v.view }))}
                        />
                      ))}
                    </Box>
                  </Box>
                </Box>
              )
            })}
            {/* 最後の段の空きを見えないマスで埋め、他の段と同じ幅にそろえる */}
            {Array.from({ length: grid.columns - line.length }, (_, i) => (
              <Box key={`filler:${i}`} width={0} flexGrow={1} flexShrink={1} minWidth={0} />
            ))}
          </Box>
        ))}
      </Box>
    )
  })
}

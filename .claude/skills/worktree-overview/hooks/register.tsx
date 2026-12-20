import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { CellView, DiffSummary, Overview, UnityAction, WorktreeRow } from '../types'

const PANE = 'worktree-overview'
const TITLE = 'ワークツリー一覧'
const REFRESH_MS = 30_000
// 1 ワークツリーの枠に最低限必要な行数（外枠の線 2 行 + 見出しの枠 3 行 + ボタンの列 4 行）
const MIN_ROW_HEIGHT = 9
// 右端のボタンの列に確保する横幅
const BUTTONS_WIDTH = 6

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
  { shape: 'overview-2' },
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

async function runUnity($: EngineInterface, command: UnityCommand, path: string) {
  if ((await read($, actions))[path]?.isBusy) {
    return
  }
  const set = (action: UnityAction) => update($, actions, old => ({ ...old, [path]: action }))
  const { argv, running, done, failed } = UNITY_COMMANDS[command]
  await set({ text: running, isError: false, isBusy: true })

  let detail = ''
  let isError = false
  try {
    const ran = await $.process.run(argv(path), { timeoutMs: 60_000 })
    isError = ran.exitCode !== 0
    detail = (ran.stderr || ran.stdout).trim().split(/\r?\n/).slice(-3).join(' ')
  } catch (error) {
    isError = true
    detail = String(error)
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
          $.process.run(['git', '-C', w.path, 'status', '--porcelain']),
          $.process.run(['git', '-C', w.path, 'log', '-1', '--format=%h %s (%cr)']),
          collectDiff($, w.path),
        ])
        const state = editors.get(normalize(w.path))

        return {
          path: w.path,
          name: w.path.replace(/\\/g, '/').split('/').pop() ?? w.path,
          branch: w.branch,
          changes: status.stdout.split(/\r?\n/).filter(l => l.trim() !== '').length,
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

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'worktrees', description: 'ワークツリー一覧のパネルを開く' })
    void $.ui.open({ id: PANE, title: TITLE })
    void refresh($)
    $.clock.every(REFRESH_MS, () => void refresh($))

    return next(e)
  })

  on('command.run', { command: 'worktrees' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    void refresh($)

    return { text: 'ワークツリー一覧を開きました。' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const now = await read($, overview)
    const selected = await read($, views)
    const results = await read($, actions)
    const summaryOf = await read($, summaries)

    // ペインの縦横をグリッドの行数・列数で割って、1 マスの大きさを決める
    const bodyRows = e.props.scroll.bodyRows
    const listRows = bodyRows - 2 - (now.error ? 1 : 0)
    const grid = gridOf(now.rows.length)
    const cellHeight = Math.max(MIN_ROW_HEIGHT, Math.floor(listRows / grid.rows))
    const cellWidth = Math.floor(e.props.bodyColumns / grid.columns)
    // 枠線と左右の余白（計 4）、ボタンの列、間の 1 を引いた残りが内容の幅
    const contentWidth = Math.max(1, cellWidth - 4 - BUTTONS_WIDTH - 1)

    return (
      <Box flexDirection="column" minHeight={bodyRows}>
        <Box gap="sm">
          <Text dimColor>{now.updatedAt ? `更新 ${now.updatedAt}（30秒ごと）` : '読み込み中…'}</Text>
          <Button key="refresh" dimColor onPress={() => refresh($)}>
            更新
          </Button>
        </Box>
        <Text dimColor wrap="truncate-end">{LEGEND}</Text>
        {now.error && <Text color="error">{now.error}</Text>}
        {chunk(now.rows, grid.columns).map(line => (
          <Box key={line[0].path} flexDirection="row" height={cellHeight} flexShrink={0}>
            {line.map(row => {
              const view = selected[row.path] ?? 'all'
              const shows = (item: CellView) => view === 'all' || view === item
              const result = results[row.path]
              const summary = summaryOf[row.path]

              return (
                <Box
                  key={row.path}
                  flexDirection="column"
                  borderStyle="round"
                  paddingX={1}
                  width={cellWidth}
                  height={cellHeight}
                  flexShrink={0}
                >
                  <Box gap="sm" borderStyle="single" borderColor="suggestion" paddingX={1} flexShrink={0}>
                    <Text bold wrap="truncate-end">{row.name}</Text>
                    <Text color="suggestion" wrap="truncate-end">{row.branch}</Text>
                  </Box>
                  <Box flexDirection="row" flexWrap="nowrap" alignItems="flex-start" justifyContent="space-between">
                    <Box flexDirection="column" width={contentWidth} flexShrink={1} minWidth={0} overflow="hidden">
                      {shows('changes') && (
                        <Text dimColor={row.changes === 0} color={row.changes > 0 ? 'warning' : undefined} wrap="truncate-end">
                          {row.changes === 0 ? '変更なし' : `未コミットの変更 ${row.changes} 件`}
                        </Text>
                      )}
                      {view === 'changes' && (
                        <Box flexDirection="column" alignItems="flex-start">
                          {summary?.diffKey === row.diffKey ? (
                            <Text dimColor wrap="truncate-end">要約済み（差分が変わると押せます）</Text>
                          ) : (
                            <Button key={`summary:${row.path}`} onPress={() => summarize($, row.path)}>
                              変更差分の要約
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
                      {shows('unity') && (
                        <Text dimColor={row.unity === '停止'} wrap="truncate-end">Unity: {row.unity}</Text>
                      )}
                      {view === 'unity' && (
                        <Box flexDirection="column" alignItems="flex-start">
                          <Button key={`open:${row.path}`} onPress={() => runUnity($, 'open', row.path)}>
                            Unityを起動する
                          </Button>
                          <Button key={`close:${row.path}`} onPress={() => runUnity($, 'close', row.path)}>
                            Unityを閉じる
                          </Button>
                          {result && (
                            <Text color={result.isError ? 'error' : undefined} dimColor={!result.isError} wrap="truncate-end">
                              {result.text}
                            </Text>
                          )}
                        </Box>
                      )}
                    </Box>
                    <Box flexDirection="column" alignItems="flex-end" width={BUTTONS_WIDTH} flexShrink={0}>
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
          </Box>
        ))}
      </Box>
    )
  })
}

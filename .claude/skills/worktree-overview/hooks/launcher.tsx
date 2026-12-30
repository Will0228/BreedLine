import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { LauncherStatus } from '../types'

// Unity ランチャーのパネル。VS Code は別のプラグインのパネルのタブに持ち主の名前を添えるので、
// それが出ないようにワークツリー一覧と同じプラグインに置く

export const LAUNCHER_PANE = 'unity-launcher'
export const LAUNCHER_TITLE = 'Unity ランチャー'

const status = atom(
  { plugin: 'worktree-overview', key: 'launcherStatus' } as const,
  { text: '待機中', isError: false, isBusy: false },
  { shape: 'status-1' },
)

type Action = { label: string; argv: string[]; timeoutMs: number }

// The session's working directory is the Unity project folder.
const ACTIONS: Record<'open' | 'play' | 'stop', Action> = {
  open: { label: 'エディタを開く', argv: ['unity', 'open', '.'], timeoutMs: 60_000 },
  play: {
    label: 'ゲームを開始',
    argv: ['unity', 'command', 'editor.playmode', 'start', '--project-path', '.'],
    timeoutMs: 30_000,
  },
  stop: {
    label: '停止',
    argv: ['unity', 'command', 'editor.playmode', 'stop', '--project-path', '.'],
    timeoutMs: 30_000,
  },
}

export const registerLauncher = (on: Parameters<Register>[0]) => {
  // 起動時の登録は register.tsx の session.start が行う（同じイベントは 1 回しか登録できない）
  on('command.run', { command: 'unity' }, async $ => {
    await $.ui.open({ id: LAUNCHER_PANE, title: LAUNCHER_TITLE })

    return { text: 'Unity ランチャーを開きました。' }
  })

  on('ui.render', { component: 'Pane', requestId: LAUNCHER_PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const now = await read($, status)

    const runAction = async (action: Action) => {
      if ((await read($, status)).isBusy) {
        return
      }
      await update($, status, () => ({ text: `${action.label}: 実行中…`, isError: false, isBusy: true }))
      let next: LauncherStatus
      try {
        const ran = await $.process.run(action.argv, { timeoutMs: action.timeoutMs })
        const output = (ran.stdout || ran.stderr).trim().split('\n').slice(-3).join('\n')
        next = {
          text: `${action.label}: ${ran.exitCode === 0 ? '完了' : `失敗 (exit ${ran.exitCode})`}${output ? `\n${output}` : ''}`,
          isError: ran.exitCode !== 0,
          isBusy: false,
        }
      } catch (error) {
        next = { text: `${action.label}: 実行できませんでした\n${String(error)}`, isError: true, isBusy: false }
      }
      await update($, status, () => next)
      if (next.isError) {
        $.ui.toast(`${action.label} に失敗しました`)
      }
    }

    return (
      <Box flexDirection="column" gap="sm">
        <Text bold>BreedLine</Text>
        <Box gap="sm">
          <Button key="play" variant="primary" onPress={() => runAction(ACTIONS.play)}>
            ▶ {ACTIONS.play.label}
          </Button>
          <Button key="stop" onPress={() => runAction(ACTIONS.stop)}>
            ■ {ACTIONS.stop.label}
          </Button>
        </Box>
        <Button key="open" dimColor onPress={() => runAction(ACTIONS.open)}>
          {ACTIONS.open.label}
        </Button>
        <Text color={now.isError ? 'error' : undefined} dimColor={!now.isError}>
          {now.text}
        </Text>
      </Box>
    )
  })
}

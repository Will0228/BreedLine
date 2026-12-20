import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { LauncherStatus } from '../types'

const PANE = 'unity-launcher'
const TITLE = 'Unity ランチャー'

const status = atom(
  { plugin: 'unity-launcher', key: 'status' } as const,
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

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'unity', description: 'Unity ランチャーのパネルを開く' })
    void $.ui.open({ id: PANE, title: TITLE })

    return next(e)
  })

  on('command.run', { command: 'unity' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })

    return { text: 'Unity ランチャーを開きました。' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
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

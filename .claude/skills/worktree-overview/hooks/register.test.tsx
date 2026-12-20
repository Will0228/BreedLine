import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'worktree-overview',
  component: 'Pane',
  requestId: 'worktree-overview',
  props: {
    title: 'ワークツリー一覧',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const ok = (stdout: string) => ({
  value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

test('各ワークツリーのブランチ・変更数・Unity の状態を表示する', async ($, on) => {
  on('command.register', () => ({ value: { command: 'worktrees' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: Date.UTC(2026, 11, 20, 3, 4, 5) }))
  const commands: string[] = []
  let aShow = 'commit abc\n+initial\n'
  let bDiff = 'diff --git a/a.cs b/a.cs\n+class A {}\n'
  on('ui.toast', () => ({ value: undefined }))
  const prompts: string[] = []
  on('model.complete', (_, e) => {
    prompts.push(e.prompt)
    expect([e.model, e.effort]).toEqual(['sonnet', 'medium'])

    return { value: { isAnswered: true, text: '- UI を追加\n', model: 'claude-sonnet-5-5', usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }
  })
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    if (argv.startsWith('unity open')) {
      commands.push(argv)

      return ok('')
    }
    if (argv.startsWith('unity close')) {
      commands.push(argv)

      return { value: { ...ok('').value, exitCode: 1, stderr: 'unsaved scenes' } }
    }
    if (argv.startsWith('git worktree list')) {
      return ok('worktree C:/w/A\nHEAD 1\nbranch refs/heads/main\n\nworktree C:/w/B\nHEAD 2\nbranch refs/heads/feature\n')
    }
    if (argv.startsWith('unity status')) {
      return ok(JSON.stringify({ data: { instances: [{ projectPath: 'C:\\w\\B', state: 'ready' }] } }))
    }
    if (argv.includes('C:/w/A status')) {
      return ok('')
    }
    if (argv.includes('C:/w/B status')) {
      return ok(' M a.cs\n?? b.cs\n')
    }
    if (argv.includes('C:/w/B diff HEAD')) {
      return ok(bDiff)
    }
    if (argv.includes('C:/w/A diff HEAD')) {
      return ok('')
    }
    if (argv.includes('C:/w/A show')) {
      return ok(aShow)
    }

    return ok('abc1234 Initial (2 hours ago)\n')
  })

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  for (const surface of ['terminal', 'vscode'] as const) {
    bDiff = `diff --git a/a.cs b/a.cs\n+class A {} // ${surface}\n`
    aShow = `commit abc\n+initial ${surface}\n`
    prompts.length = 0
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'refresh' })
    expect((await ui.find({ type: 'Text', text: /^feature$/ }))?.text).toBe('feature')
    expect((await ui.find({ type: 'Text', text: /2 件/ }))?.text).toBe('未コミットの変更 2 件')
    expect((await ui.find({ type: 'Text', text: /変更なし/ }))?.text).toBe('変更なし')
    expect((await ui.find({ type: 'Text', text: /起動中/ }))?.text).toBe('Unity: 起動中')

    // 片方の枠で「変更」を選ぶと、その枠だけ他の項目が消える
    await ui.press({ key: 'changes:C:/w/B' })
    expect((await ui.find({ type: 'Text', text: /2 件/ }))?.text).toBe('未コミットの変更 2 件')
    expect(await ui.find({ type: 'Text', text: /起動中/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /停止/ }))?.text).toBe('Unity: 停止')

    // 要約ボタンは「変更」を選んだ枠にだけ出て、未コミットの差分を要約する
    expect(await ui.find({ key: 'summary:C:/w/A' })).toBeUndefined()
    await ui.press({ key: 'summary:C:/w/B' })
    expect(prompts[0]).toContain('+class A {}')
    expect(prompts[0]).toContain('b.cs')
    expect((await ui.find({ type: 'Text', text: /UI を追加/ }))?.text).toBe('未コミットの変更:\n- UI を追加')

    // 要約した後は、差分が変わるまでボタンが出ない
    expect(await ui.find({ key: 'summary:C:/w/B' })).toBeUndefined()
    await ui.press({ key: 'refresh' })
    expect(await ui.find({ key: 'summary:C:/w/B' })).toBeUndefined()
    bDiff += '+class B {}\n'
    await ui.press({ key: 'refresh' })
    expect(await ui.find({ key: 'summary:C:/w/B' })).toBeDefined()

    // 変更の無い枠では最後のコミットを要約する
    await ui.press({ key: 'changes:C:/w/A' })
    await ui.press({ key: 'summary:C:/w/A' })
    expect(prompts[1]).toContain('最後のコミット')
    expect(prompts[1]).toContain('+initial')
    await ui.press({ key: 'all:C:/w/A' })

    // 起動・終了ボタンは「Unity」を選んだ枠にだけ出る
    expect(await ui.find({ key: 'open:C:/w/B' })).toBeUndefined()
    await ui.press({ key: 'unity:C:/w/B' })
    expect(await ui.find({ key: 'open:C:/w/A' })).toBeUndefined()

    commands.length = 0
    await ui.press({ key: 'open:C:/w/B' })
    expect(commands).toEqual(['unity open C:/w/B --non-interactive --no-banner'])
    expect((await ui.find({ type: 'Text', text: /起動を指示しました/ }))?.text).toBe('起動を指示しました')

    // 閉じるときは --if-saved を付け、拒否されたら理由を出す
    await ui.press({ key: 'close:C:/w/B' })
    expect(commands[1]).toBe('unity close C:/w/B --if-saved --non-interactive --no-banner')
    expect((await ui.find({ type: 'Text', text: /閉じられませんでした/ }))?.text).toBe('閉じられませんでした: unsaved scenes')

    // 「すべて」で元に戻る
    await ui.press({ key: 'all:C:/w/B' })
    expect((await ui.find({ type: 'Text', text: /起動中/ }))?.text).toBe('Unity: 起動中')
    await ui.unmount()
  }
})

import { expect, mock, test } from 'claude-code/testing'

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
  const NOW = Date.UTC(2026, 11, 20, 3, 4, 5)
  on('clock.now', () => ({ value: NOW }))
  on('session.id', () => ({ value: 'self' }))
  mock.env(on, { USERPROFILE: 'C:/Users/me' })
  // A の会話ログは 30 秒前に更新された。同期の記録は止まっている
  on('fs.list', (_, e) =>
    e.path.replace(/\\/g, '/') === 'C:/Users/me/.claude/projects/C--w-A'
      ? { value: [{ name: 's.jsonl', kind: 'file', size: 1, mtimeMs: NOW - 30_000, isLink: false }] }
      : { deny: 'ENOENT' },
  )
  // 別のセッションが書いた記録: B では 3 分前から作業中、A のものは heartbeat が止まっている
  mock.store(on, {
    'activity:other-b': { cwd: 'C:\\w\\B\\', isBusy: true, since: NOW - 3 * 60_000, prompt: 'Player の移動を実装して', heartbeat: NOW - 10_000 },
    'activity:other-a': { cwd: 'C:/w/A', isBusy: true, since: NOW - 60 * 60_000, prompt: '古い', heartbeat: NOW - 10 * 60_000 },
    'activity:gone': { cwd: 'C:/w/A', isBusy: false, since: 0, prompt: '', heartbeat: NOW - 2 * 24 * 60 * 60_000 },
  })
  const commands: string[] = []
  let aShow = 'commit abc\n+initial\n'
  let bDiff = 'diff --git a/a.cs b/a.cs\n+class A {}\n'
  on('ui.toast', () => ({ value: undefined }))
  const prompts: string[] = []
  on('model.complete', (_, e) => {
    // エラーの翻訳は haiku、差分の要約は sonnet
    if (e.model === 'haiku') {
      return { value: { isAnswered: true, text: '未保存のシーンがあります', model: 'claude-haiku-5-5', usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }
    }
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
      return ok(' M a.cs\n?? b.cs\n' + Array.from({ length: 30 }, (_, i) => ` M Assets/x${i}.prefab\n`).join(''))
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
    expect(await ui.find({ type: 'Text', text: /32 件/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /変更なし/ }))?.text).toBe('変更なし')
    expect((await ui.find({ type: 'Text', text: /起動中/ }))?.text).toBe('Unity: 起動中')

    // 各ワークツリーの Claude の作業状態（パスの書き方の違いは同じワークツリーとみなす）
    expect((await ui.find({ type: 'Text', text: /作業中（/ }))?.text).toBe('🤖 Claude: 作業中（3 分）')
    expect((await ui.find({ type: 'Text', text: /Player/ }))?.text).toBe('「Player の移動を実装して」')
    // 作業中のワークツリーは、フォルダ名の行の右端に「作業中」が出る（B は同期、A はログから）
    expect((await ui.find({ type: 'Text', text: /^作業中$/ }))?.text).toBe('作業中')

    // 同期は止まっているが会話ログが最近更新されているので、動いている可能性として出す
    expect((await ui.find({ type: 'Text', text: /可能性/ }))?.text).toBe('🤖 Claude: 作業中の可能性（同期なし・ログ 1 分未満前に更新）')

    // 片方の枠で「変更」を選ぶと、その枠だけ他の項目が消える
    await ui.press({ key: 'changes:C:/w/B' })
    expect(await ui.find({ type: 'Text', text: /32 件/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /起動中/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /停止/ }))?.text).toBe('Unity: 停止')

    // 📝 の枠にはタブが出て、「アセット毎」では要約ボタンが隠れる
    await ui.press({ key: 'tab-assets:C:/w/B' })
    expect(await ui.find({ key: 'summary:C:/w/B' })).toBeUndefined()

    // .cs とそれ以外に分かれ、入りきらない分は ▼ で送る
    expect((await ui.find({ type: 'Text', text: /^C# スクリプト/ }))?.text).toBe('C# スクリプト（2）')
    expect((await ui.find({ type: 'Text', text: /a\.cs$/ }))?.text).toBe('変更 a.cs')
    expect((await ui.find({ type: 'Text', text: /b\.cs$/ }))?.text).toBe('新規 b.cs')
    expect(await ui.find({ type: 'Text', text: /x29\.prefab/ })).toBeUndefined()
    expect(await ui.find({ key: 'up:C:/w/B' })).toBeUndefined()
    for (let i = 0; i < 20 && !(await ui.find({ type: 'Text', text: /x29\.prefab/ })); i++) {
      await ui.press({ key: 'down:C:/w/B' })
    }
    expect((await ui.find({ type: 'Text', text: /x29\.prefab/ }))?.text).toBe('変更 Assets/x29.prefab')
    expect(await ui.find({ key: 'down:C:/w/B' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^C# スクリプト/ })).toBeUndefined()
    while (await ui.find({ key: 'up:C:/w/B' })) {
      await ui.press({ key: 'up:C:/w/B' })
    }
    expect((await ui.find({ type: 'Text', text: /^C# スクリプト/ }))?.text).toBe('C# スクリプト（2）')
    await ui.press({ key: 'tab-summary:C:/w/B' })
    expect(await ui.find({ key: 'tab-summary:C:/w/A' })).toBeUndefined()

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
    expect((await ui.find({ type: 'Text', text: /閉じられませんでした/ }))?.text).toBe('閉じられませんでした: 未保存のシーンがあります')

    // 「すべて」で元に戻る
    await ui.press({ key: 'all:C:/w/B' })
    expect((await ui.find({ type: 'Text', text: /起動中/ }))?.text).toBe('Unity: 起動中')
    await ui.unmount()
  }
})

test('人の返事を待っているワークツリーは、フォルダ名の行に赤の「指示待ち」を出す', async ($, on) => {
  const NOW = Date.UTC(2026, 11, 20, 3, 4, 5)
  on('command.register', () => ({ value: { command: 'worktrees' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: NOW }))
  on('session.id', () => ({ value: 'self' }))
  on('fs.list', () => ({ deny: 'ENOENT' }))
  mock.env(on, { USERPROFILE: 'C:/Users/me' })
  mock.store(on, {
    'activity:other': { cwd: 'C:/w/A', isBusy: true, isWaiting: true, since: NOW - 60_000, prompt: 'x', heartbeat: NOW },
  })
  on('process.run', (_, e) =>
    e.argv.join(' ').startsWith('git worktree list') ? ok('worktree C:/w/A\nHEAD 1\nbranch refs/heads/main\n') : ok(''),
  )

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })

  // ターミナルは文字で描く（点滅は 1 秒ごとの描き直し）
  const term = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await term.press({ key: 'refresh' })
  // 点滅しているので、点灯（指示待ち）か消灯（空白）のどちらかの赤い文字がある
  const mark = await term.find({ type: 'Text', text: /^(指示待ち| {8})$/ })
  expect(mark?.props.color).toBe('red')
  expect(await term.find({ type: 'Text', text: /^作業中$/ })).toBeUndefined()
  await term.unmount()

  // VS Code は CSS アニメーションで点滅する SVG で描く
  const code = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await code.press({ key: 'refresh' })
  expect(await code.find({ type: 'Svg' })).toBeDefined()
  await code.unmount()
})

test('更新間隔を選ぶと、その間隔で更新し直して覚えておく', async ($, on) => {
  const periods: number[] = []
  on('command.register', () => ({ value: { command: 'worktrees' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.every', (_, e) => {
    periods.push(e.ms)

    return { value: undefined }
  })
  on('clock.now', () => ({ value: 0 }))
  on('session.id', () => ({ value: 'self' }))
  on('fs.list', () => ({ deny: 'ENOENT' }))
  mock.env(on, { USERPROFILE: 'C:/Users/me' })
  // $.store の中身を確かめるため、自前の入れ物で答える
  const store = new Map<string, unknown>()
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => {
    store.set(e.key, e.value)

    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...store.keys()] }))
  on('store.delete', (_, e) => {
    store.delete(e.key)

    return { value: undefined }
  })
  on('process.run', (_, e) =>
    e.argv.join(' ').startsWith('git worktree list') ? ok('worktree C:/w/A\nHEAD 1\nbranch refs/heads/main\n') : ok(''),
  )

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  // 何も選んでいなければ 30 秒ごと
  expect(periods).toContain(30_000)

  for (const surface of ['terminal', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    // 候補が上から順に並び、今の間隔が選ばれている
    const picker = await ui.find({ key: 'interval' })
    expect(picker?.props.options.map((o: { label: string }) => o.label)).toEqual(['10秒ごと', '30秒ごと', '1分ごと', '5分ごと', '10分ごと', '自動更新しない'])
    expect(picker?.props.value).toBe('30000')

    // 選ぶと、その間隔でタイマーをかけ直して $.store に残す
    periods.length = 0
    await ui.select({ key: 'interval', value: '600000' })
    expect(periods).toContain(600_000)
    expect(store.get('settings:refreshMs')).toBe(600_000)
    expect((await ui.find({ key: 'interval' }))?.props.value).toBe('600000')

    // 「自動更新しない」はタイマーをかけない
    periods.length = 0
    await ui.select({ key: 'interval', value: '0' })
    expect(periods.filter(ms => ms === 0 || ms === 600_000)).toEqual([])
    expect(store.get('settings:refreshMs')).toBe(0)

    await ui.select({ key: 'interval', value: '30000' })
    await ui.unmount()
  }
})

test('前のセッションで選んだ更新間隔で始まる', async ($, on) => {
  const periods: number[] = []
  on('command.register', () => ({ value: { command: 'worktrees' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  // かけた間隔だけ記録し、周期は断って止める（テストの後まで回り続けないように）
  on('clock.every', (_, e) => {
    periods.push(e.ms)

    return { deny: 'テストでは回さない' }
  })
  on('clock.now', () => ({ value: 0 }))
  on('session.id', () => ({ value: 'self' }))
  on('fs.list', () => ({ deny: 'ENOENT' }))
  mock.env(on, { USERPROFILE: 'C:/Users/me' })
  mock.store(on, { 'settings:refreshMs': 600_000 })
  on('process.run', () => ok(''))

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  expect(periods).toContain(600_000)
  expect(periods).not.toContain(30_000)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'refresh' })
  expect((await ui.find({ key: 'interval' }))?.props.value).toBe('600000')
  await ui.unmount()
})

test('Unity の起動・終了のエラーは日本語に訳し、訳せなければ原文を出す', async ($, on) => {
  on('command.register', () => ({ value: { command: 'worktrees' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.id', () => ({ value: 'self' }))
  on('fs.list', () => ({ deny: 'ENOENT' }))
  mock.env(on, { USERPROFILE: 'C:/Users/me' })
  mock.store(on, {})
  let canTranslate = true
  const asked: string[] = []
  on('model.complete', (_, e) => {
    asked.push(String(e.prompt))

    return canTranslate
      ? { value: { isAnswered: true, text: '不明なオプションです: --if-saved\n', model: 'claude-haiku-5-5', usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }
      : { deny: 'モデルを呼べない' }
  })
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    if (argv.startsWith('unity close')) {
      return { value: { ...ok('').value, exitCode: 2, stderr: "error: unknown option '--if-saved'\nAgent skill: unity skill show ...\n" } }
    }

    return argv.startsWith('git worktree list') ? ok('worktree C:/w/A\nHEAD 1\nbranch refs/heads/main\n') : ok('')
  })

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'unity:C:/w/A' })
  await ui.press({ key: 'close:C:/w/A' })
  expect(asked[0]).toContain("unknown option '--if-saved'")
  expect(asked[0]).not.toContain('Agent skill:')
  expect((await ui.find({ type: 'Text', text: /閉じられませんでした/ }))?.text).toBe('閉じられませんでした: 不明なオプションです: --if-saved')

  canTranslate = false
  await ui.press({ key: 'close:C:/w/A' })
  expect((await ui.find({ type: 'Text', text: /閉じられませんでした/ }))?.text).toBe("閉じられませんでした: error: unknown option '--if-saved'")
  await ui.unmount()
})

test('起動済みのワークツリーは、起動せずにその Unity を前面に表示する', async ($, on) => {
  on('command.register', () => ({ value: { command: 'worktrees' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.id', () => ({ value: 'self' }))
  on('fs.list', () => ({ deny: 'ENOENT' }))
  mock.env(on, { HOME: '/Users/me' })
  mock.store(on, {})
  const unity = '/Applications/Unity/Hub/Editor/6000.0.1f1/Unity.app'
  const editorA = `  101 ${unity}/Contents/MacOS/Unity -projectpath /w/My Game -useHub -hubIPC\n`
  const editorB = `  202 ${unity}/Contents/MacOS/Unity -projectPath /w/B\n`
  // アセット取り込み用の子プロセスは、画面が無いので起動中とは数えない
  const worker = `  303 ${unity}/Contents/MacOS/Unity -adb2 -batchMode -noUpm -projectPath /w/C\n`
  let processes = editorA + worker
  const commands: string[][] = []
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    if (argv.startsWith('ps ')) {
      return ok(processes)
    }
    if (['open', 'osascript'].includes(e.argv[0] ?? '') || argv.startsWith('unity open')) {
      commands.push([...e.argv])

      return ok('')
    }

    return argv.startsWith('git worktree list')
      ? ok('worktree /w/My Game\nHEAD 1\nbranch refs/heads/main\n\nworktree /w/C\nHEAD 2\nbranch refs/heads/c\n')
      : ok('')
  })

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'unity:/w/My Game' })
  await ui.press({ key: 'unity:/w/C' })
  expect((await ui.find({ key: 'open:/w/C' }))?.text).toBe('Unityを起動する もしくは 表示する')

  // Unity が 1 つだけなら open
  await ui.press({ key: 'open:/w/My Game' })
  expect(commands.at(-1)).toEqual(['open', unity])
  expect((await ui.find({ type: 'Text', text: /表示しました/ }))?.text).toBe('表示しました')

  // 複数あれば PID で指定する
  processes = editorA + editorB + worker
  await ui.press({ key: 'open:/w/My Game' })
  expect([commands.at(-1)?.[0], commands.at(-1)?.at(-1)]).toEqual(['osascript', '101'])

  // 起動していないワークツリーは今まで通り起動する
  await ui.press({ key: 'open:/w/C' })
  expect(commands.at(-1)?.join(' ')).toBe('unity open /w/C --non-interactive --no-banner')
  await ui.unmount()
})

test('イラスト作成: 図形のボタンで描ける状態のページを開き、描いた内容はページのボタンか5分ごとにキャンバスへ反映する', async ($, on) => {
  const opened: string[] = []
  on('command.register', () => ({ value: { command: 'illustration' } }))
  on('ui.open', (_, e) => {
    opened.push(e.title ?? '')

    return { value: { isPlaced: true } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const clock = mock.clock(on)
  on('session.id', () => ({ value: 'self' }))
  on('fs.list', () => ({ deny: 'ENOENT' }))
  mock.env(on, { HOME: '/Users/me' })
  mock.store(on, {})
  on('process.run', () => ok(''))

  // ブラウザのページを配る子プロセスの代わり。emit した文字列を標準出力として渡す
  const argv: string[][] = []
  const sent: { canvas?: { items: unknown[]; shownAt: number }; open?: true; shape?: string }[] = []
  const pieces: unknown[] = []
  const emit = (piece: unknown) => pieces.push(piece)
  const say = (text: string) => emit({ stream: 'stdout', text })
  on('process.open', (_, e) => {
    argv.push([...e.argv])

    return { value: {} }
  })
  on('process.send', (_, e) => {
    sent.push(JSON.parse(e.text))

    return { value: undefined }
  })
  on('process.read', async () => {
    while (pieces.length === 0) {
      await clock.sleep(10_000)
    }

    return { value: pieces.shift() as never }
  })

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  expect(opened).toEqual(['ワークツリー一覧', 'イラスト作成', '文作成'])

  const pane = { ...PANE, requestId: 'illustration', props: { ...PANE.props, title: 'イラスト作成' } }
  const ui = await $.ui.mount({ ...pane, surface: 'vscode' })
  // 溜めた出力を、子プロセスの代わりが読み終えるまで時計を進める
  const settle = () => clock.advance(10_000)
  const source = async () => String((await ui.find({ type: 'Svg' }))?.props.source)
  expect((await ui.find({ type: 'Svg' }))?.props.alt).toBe('空のキャンバス')

  // パネルのボタンは図形を載せず、その図形を選んだ状態でページを開く
  await ui.press({ key: 'circle' })
  expect(argv.length).toBe(1)
  expect(argv[0]?.at(-1)).toContain('/canvas/server.py')
  expect(sent[0]?.canvas?.items).toEqual([])
  expect(sent[1]).toEqual({ open: true, shape: 'circle' })
  expect((await ui.find({ type: 'Svg' }))?.props.alt).toBe('空のキャンバス')
  say('{"url": "http://127.0.0.1:1/x/"}\n')
  await settle()
  expect((await ui.find({ type: 'Text', text: /編集中/ }))?.text).toContain('http://127.0.0.1:1/x/')

  // ページでの操作は、途中で切れて届いてもキャンバスに出て、ページへも送り返す
  say('{"op": {"type": "add", "shape": "circle", "x": 62, "y": 62, "w": 84, "h": 40}}\n')
  say('{"op": {"type": "add", "shape": "square", "x": 186, "y": 62, "w": 80, "h": 80}}\n')
  say('{"op": {"type": "add", "shape": "triangle", "x": 700')
  say('.4, "y": 400, "w": 101, "h": 50}}\n{"op": {"type": "update", "id": 1, "x": 900, "y": -50, "w": 84, "h": 40, "angle": -270}}\n')
  await settle()
  expect(sent.at(-1)?.canvas?.items).toEqual([
    { id: 1, shape: 'circle', x: 900, y: 44, w: 84, h: 40, angle: 90 },
    { id: 2, shape: 'square', x: 186, y: 62, w: 80, h: 80, angle: 0 },
    { id: 3, shape: 'triangle', x: 700.4, y: 400, w: 101, h: 50, angle: 0 },
  ])
  expect(await source()).not.toContain('<path')
  // 反映のボタンはページ側にだけある
  expect(await ui.find({ key: 'publish' })).toBeUndefined()
  const shownBefore = sent.at(-1)?.canvas?.shownAt ?? 0
  say('{"op": {"type": "publish"}}\n')
  await settle()
  expect(await source()).toContain('translate(700.4 400) rotate(0)"><path d="M0 -25L50.5 25H-50.5Z"')
  // ページには反映した時刻を返す
  expect(sent.at(-1)?.canvas?.shownAt).toBeGreaterThan(shownBefore)
  expect(await source()).toContain('translate(900 44) rotate(90)"><ellipse rx="42" ry="20"')
  expect(sent.at(-1)?.canvas?.items.length).toBe(3)

  // 形の合わない操作は無視する
  const before = await source()
  say('{"op": {"type": "add", "shape": "<script>", "x": 1, "y": 1}}\n{"op": {"type": "add", "shape": "circle", "x": 1, "y": 1}}\n{"op": null}\n{"op": {"type": "update", "id": 1, "x": "1", "y": 1, "w": 9, "h": 9, "angle": 0}}\n{"op": {"type": "update", "id": 1, "x": 1, "y": 1, "w": 9, "h": 9}}\n')
  await settle()
  say('{"op": {"type": "publish"}}\n')
  await settle()
  expect(await source()).toBe(before)

  // ボタンを押さなくても、5 分たつと反映する
  say('{"op": {"type": "update", "id": 2, "x": 500, "y": 500, "w": 120, "h": 60, "angle": 30}}\n')
  await settle()
  expect(await source()).toBe(before)
  await clock.advance(5 * 60_000)
  expect(await source()).toContain('translate(500 500) rotate(30)"><rect x="-60" y="-30" width="120" height="60"')
  const after = await source()

  // 開いている間は、子プロセスを増やさずにブラウザだけ開き直す
  await ui.press({ key: 'browser' })
  expect(argv.length).toBe(1)
  expect(sent.at(-1)).toEqual({ open: true })

  // 子プロセスが落ちたら理由を出し、もう一度開ける。図形は残る
  emit({ stream: 'stderr', text: 'Traceback\nOSError: だめ\n' })
  emit({ exit: { code: 1, signal: null } })
  await settle()
  expect((await ui.find({ type: 'Text', text: /開けませんでした/ }))?.text).toContain('OSError: だめ')
  expect(await source()).toBe(after)
  await ui.press({ key: 'browser' })
  expect(argv.length).toBe(2)
  emit({ exit: { code: 0, signal: null } })
  await settle()
  expect(await ui.find({ type: 'Text', text: /編集中/ })).toBeUndefined()
  await ui.unmount()

  const term = await $.ui.mount({ ...pane, surface: 'terminal' })
  expect((await term.find({ type: 'Text', text: /キャンバス/ }))?.text).toBe('キャンバス: 丸、四角、三角')
  await term.unmount()
})

test('左上のタブは、表示中以外がボタンになり、押すと閉じて開き直して前面に出す', async ($, on) => {
  const calls: string[] = []
  on('clock.now', () => ({ value: 1_000_000 }))
  on('ui.close', (_, e) => {
    calls.push(`close:${e.id}`)

    return { value: undefined }
  })
  on('ui.open', (_, e) => {
    calls.push(`open:${e.id}`)

    return { value: { isPlaced: true } }
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'pane-tabs' }))?.props).toMatchObject({ flexWrap: 'wrap' })
  expect((await ui.find({ key: 'pane-tab:worktree-overview' }))?.type).toBe('Box')
  await ui.press({ key: 'pane-tab:illustration' })
  expect(calls).toEqual(['close:illustration', 'open:illustration'])
  await ui.unmount()
})

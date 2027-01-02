import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { Group } from '../types'

const PANE = {
  plugin: 'worktree-overview',
  component: 'Pane',
  requestId: 'text-composer',
  props: {
    title: '文作成',
    isFocused: false,
    bodyColumns: 120,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const SURFACES = ['terminal', 'vscode'] as const
const A = { id: 'a', label: '目的', text: '敵の移動を直す' }
const B = { id: 'b', label: '制約', text: '既存の動作は変えない\nテストも書く' }
const C = { id: 'c', label: '未設定', text: '' }
const GROUPS: Group[] = [
  { id: 'g1', label: '注意', phrases: [A, B] },
  { id: 'g2', label: '確認', phrases: [C] },
]

const stand = (on: On, stored: unknown, env: Record<string, string> = {}) => {
  on('command.register', () => ({ value: { command: 'compose' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  // 同じプラグインのワークツリー一覧とイラスト作成が、セッションの開始時に使う分
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 1_000_000 }))
  on('session.id', () => ({ value: 'self' }))
  on('store.keys', () => ({ value: [] }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  mock.env(on, env)
  const store = new Map<string, unknown>(stored === undefined ? [] : [['composerGroups', stored]])
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => {
    store.set(e.key, e.value)

    return { value: undefined }
  })

  return { store, all: () => (store.get('composerGroups') as Group[]).flatMap(g => g.phrases) }
}

const START = { cwd: '/', surface: 'vscode', isInteractive: true } as const

// ターミナルはボタン、VS Code は文字に重ねた見えないリンクを押す
const phrase = (surface: (typeof SURFACES)[number], id: string) =>
  surface === 'terminal'
    ? { key: `phrase:${id}` }
    : { key: `phrase:${id}`, link: { href: `https://compose.invalid/${id}` } }

const mode = (to: 'compose' | 'edit') => ({ key: `mode:${to}` })

for (const surface of SURFACES) {
  test(`最初は画像どおりの見出しとボタンが、文字の幅の枠で並ぶ (${surface})`, async ($, on) => {
    stand(on, undefined)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ key: 'current-mode' }))?.text).toBe('作成')
    // 各見出しのボタンは、折り返す 1 つの並びに、幅を決めずに置く
    for (const [group, count] of [['cautions', 7], ['tests', 8]] as const) {
      const found = await ui.find({ key: `group:${group}` })
      const row = (found?.children[1] as { children: { props: object; children: { props: object }[] }[] }).children[0]
      expect(row?.props).toMatchObject({ flexWrap: 'wrap' })
      expect(row?.children).toHaveLength(count)
    }
    // 見出しの帯は、注意事項が赤、テストが緑
    for (const [group, color] of [['cautions', '#f4aaaa'], ['tests', '#afdc9b']] as const) {
      const found = await ui.find({ key: `group:${group}` })
      expect((found?.children[0] as { props: object }).props).toMatchObject({ backgroundColor: color })
    }
    const first = (await ui.find({ key: 'cell:performance' }))?.props
    expect(first?.width).toBeUndefined()
    expect(first?.flexGrow).toBeUndefined()
    const inner = await ui.find({ key: 'phrase:performance' })
    if (surface === 'terminal') {
      expect(inner?.props.plain).toBe(true)
    } else {
      // 文字は「選択」欄と同じ既定の色で描き、青くなるリンクの文字はマスの外に出して切り取る
      const label = await ui.find({ type: 'Text', text: /^パフォーマンス$/ })
      expect(label?.props.color).toBeUndefined()
      expect(inner?.type).toBe('Markdown')
      expect(inner?.props.text).toMatch(/^\[(\\\n){12}パフォーマンス\]/)
      expect(first?.overflow).toBe('hidden')
    }
    // 何も選んでいなくても「選択」欄は出す。【編集】では出さない
    expect(await ui.find({ key: 'selection' })).toBeDefined()
    expect(await ui.find({ key: 'picked:cautions' })).toBeUndefined()

    await ui.press(mode('edit'))
    const fill = async (to: string) => (await ui.find({ key: `tab:${to}` }))?.props.backgroundColor
    expect([await fill('compose'), await fill('edit')]).toEqual([undefined, '#f2f53d'])
    await ui.press(mode('compose'))
    expect([await fill('compose'), await fill('edit')]).toEqual(['#f2f53d', undefined])
    await ui.press(mode('edit'))
    expect((await ui.find({ key: 'current-mode' }))?.text).toBe('編集')
    expect(await ui.find({ key: 'selection' })).toBeUndefined()
    // 何も選んでいなくても編集欄は出すが、押せない。VS Code は同じ部品に膜をかぶせて、大きさを変えない
    expect((await ui.find({ key: 'update-off' }))?.text).toBe('更新')
    expect(await ui.find({ key: 'update' })).toBeUndefined()
    if (surface === 'vscode') {
      expect(await ui.find({ key: 'editor-cover' })).toBeDefined()
      expect((await ui.find({ key: 'text:none:0' }))?.props).toMatchObject({ value: '', rows: 10 })
      await ui.press({ key: 'update-off' })
      expect(await ui.find({ type: 'Text', text: /選んでください/ })).toBeDefined()
    } else {
      expect(await ui.find({ key: 'text-off' })).toBeDefined()
      expect(await ui.find({ type: 'Input' })).toBeUndefined()
    }
    await ui.press(phrase(surface, 'disconnect'))
    expect((await ui.find({ key: 'cell:disconnect' }))?.props.backgroundColor).toBe('#f2f53d')
    // 選ぶと灰色が消えて、入力できるようになる
    expect(await ui.find({ key: 'editor-cover' })).toBeUndefined()
    expect(await ui.find({ key: 'text-off' })).toBeUndefined()
    expect((await ui.find({ key: 'text:disconnect:1' }))?.props.value).toContain('最大3つまで提案可能')
    await ui.unmount()
  })

  test(`編集: 保存済みの文を出し、更新ボタンで保存する (${surface})`, async ($, on) => {
    const { all } = stand(on, GROUPS)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press(mode('edit'))
    await ui.press(phrase(surface, 'a'))
    expect((await ui.find({ key: 'text:a:1' }))?.props.value).toBe(A.text)

    // 入力しただけでは保存されず、更新ボタンで保存される
    await ui.input({ key: 'text:a:1', text: '敵の向きを直す', kind: 'change' })
    expect(all()).toEqual([A, B, C])
    await ui.press({ key: 'update' })
    const saved = [{ ...A, text: '敵の向きを直す' }, B, C]
    expect(all()).toEqual(saved)
    expect(await ui.find({ type: 'Text', text: /^更新しました$/ })).toBeDefined()

    // 書きかけで別の項目に移ると、その入力は混ざらず、戻ると保存済みの文が出る
    await ui.input({ key: 'text:a:1', text: '書きかけ', kind: 'change' })
    await ui.press(phrase(surface, 'b'))
    await ui.press({ key: 'update' })
    expect(all()).toEqual(saved)
    await ui.press(phrase(surface, 'a'))
    expect((await ui.find({ key: 'text:a:3' }))?.props.value).toBe('敵の向きを直す')

    // 空のボタン名では保存しない
    await ui.input({ key: 'label:a:3', text: ' ', kind: 'change' })
    await ui.press({ key: 'update' })
    expect(all()).toEqual(saved)
    await ui.unmount()
  })

  test(`編集: 見出しの「+」で開くウインドウから、末尾に追加する (${surface})`, async ($, on) => {
    const { store, all } = stand(on, GROUPS)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...PANE, surface })
    const isOpen = async () => (await ui.find({ key: 'add-window' })) !== undefined
    expect(await ui.find({ key: 'open-add:g1' })).toBeUndefined()

    await ui.press(mode('edit'))
    expect(await ui.find({ key: 'open-add:g2' })).toBeDefined()
    // 「+」は色付きの帯の中で、見出しの後（右端）に黒い背景で置く
    const header = await ui.find({ key: 'header:g1' })
    expect(header?.props).toMatchObject({ backgroundColor: '#afdc9b', justifyContent: 'space-between' })
    expect(header?.text).toBe('注意+')
    expect((await ui.find({ key: 'plus:g1' }))?.props.backgroundColor).toBe('#000000')
    // 編集欄のボタンは「更新」だけ
    await ui.press(phrase(surface, 'a'))
    expect((await ui.find({ key: 'editor' }))?.text).not.toMatch(/ボタンを追加|削除/)
    expect(await ui.find({ key: 'update' })).toBeDefined()
    await ui.press({ key: 'open-add:g1' })
    expect(await ui.find({ key: 'update' })).toBeUndefined()
    expect((await ui.find({ key: 'add-window' }))?.text).toContain('「注意」に項目を追加')
    // 編集欄は出したまま。VS Code ではウインドウより先に描き、ウインドウを手前にする
    expect(await ui.find({ key: 'editor' })).toBeDefined()
    if (surface === 'vscode') {
      expect((await ui.find({ key: 'under-window' }))?.text).toContain('更新')
    }

    // ボタン名が空なら、理由を出して開いたままにする
    await ui.press({ key: 'submit-add' })
    expect(await ui.find({ type: 'Text', text: /^ボタン名を入力してください$/ })).toBeDefined()
    expect(all()).toEqual([A, B, C])

    await ui.input({ key: 'new-label:1', text: '背景', kind: 'change' })
    await ui.input({ key: 'new-text:1', text: '1 行目\n2 行目', kind: 'change' })
    await ui.press({ key: 'submit-add' })
    expect(await isOpen()).toBe(false)
    const saved = store.get('composerGroups') as Group[]
    expect(saved[0]?.phrases.map(p => p.label)).toEqual(['目的', '制約', '背景'])
    expect(saved[0]?.phrases[2]?.text).toBe('1 行目\n2 行目')
    expect(saved[1]?.phrases).toEqual([C])
    expect(await ui.find({ key: `cell:${saved[0]?.phrases[2]?.id}` })).toBeDefined()

    // 入力はキャンセルで捨てられ、次に開いたときに残らない
    await ui.press({ key: 'open-add:g2' })
    await ui.input({ key: 'new-label:2', text: '書きかけ', kind: 'change' })
    await ui.press({ key: 'cancel-add' })
    expect(await isOpen()).toBe(false)
    await ui.press({ key: 'open-add:g2' })
    expect((await ui.find({ key: 'new-label:3' }))?.props.value).toBe('')
    // Enter でも追加できる
    await ui.input({ key: 'new-label:3', text: '確認2' })
    expect((store.get('composerGroups') as Group[])[1]?.phrases.map(p => p.label)).toEqual(['未設定', '確認2'])

    // 画面や項目を切り替えると閉じる
    await ui.press({ key: 'open-add:g1' })
    await ui.press(phrase(surface, 'b'))
    expect(await isOpen()).toBe(false)
    await ui.press({ key: 'open-add:g1' })
    await ui.press(mode('compose'))
    await ui.press(mode('edit'))
    expect(await isOpen()).toBe(false)
    expect(all()).toHaveLength(5)
    await ui.unmount()
  })

  test(`削除モード: 各ボタンの「×」で、保存した文からも消す (${surface})`, async ($, on) => {
    const { store, all } = stand(on, GROUPS)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...PANE, surface })
    const toggle = () =>
      ui.press(
        surface === 'terminal' || !isOn
          ? { key: 'toggle-delete' }
          : { key: 'toggle-delete', link: { href: 'https://compose.invalid/delete-mode' } },
      )
    let isOn = false
    const flip = async () => {
      await toggle()
      isOn = !isOn
    }
    const crosses = async () =>
      (await Promise.all(['a', 'b', 'c'].map(id => ui.find({ key: `remove:${id}` })))).filter(Boolean).length

    // 切り替えは【作成】【編集】と右端の表示の間に置く
    const top = (await ui.find({ key: 'delete-mode' }))?.text
    expect(top).toBe('削除モード')
    expect(await crosses()).toBe(0)

    await ui.press(phrase(surface, 'a'))
    await flip()
    expect(await crosses()).toBe(3)
    // 削除モードの間は、ボタンの本体は押せない
    expect(await ui.find({ key: 'phrase:a' })).toBeUndefined()
    expect(all()).toEqual([A, B, C])

    const remove = (id: string) =>
      ui.press(
        surface === 'terminal'
          ? { key: `remove:${id}` }
          : { key: `remove:${id}`, link: { href: `https://compose.invalid/remove-${id}` } },
      )
    // VS Code では、丸い「×」をボタンの外側の角に重ねる
    expect((await ui.find({ type: 'Svg' })) !== undefined).toBe(surface === 'vscode')
    await remove('a')
    expect(all()).toEqual([B, C])
    expect(await ui.find({ key: 'cell:a' })).toBeUndefined()
    expect(await ui.find({ key: 'item:a' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /「目的」を削除しました/ })).toBeDefined()
    expect(await crosses()).toBe(2)

    // 大項目は、中のボタンが無くなっても残る
    await remove('c')
    expect((store.get('composerGroups') as Group[]).map(g => g.id)).toEqual(['g1', 'g2'])

    await flip()
    expect(await crosses()).toBe(0)
    expect(await ui.find({ key: 'phrase:b' })).toBeDefined()

    // 画面を切り替えたり「+」を押したりすると抜ける。入るときは編集欄を閉じる
    await flip()
    await ui.press(mode('edit'))
    isOn = false
    expect(await crosses()).toBe(0)
    await ui.press(phrase(surface, 'b'))
    await flip()
    expect(await ui.find({ key: 'update' })).toBeUndefined()
    expect(await ui.find({ key: 'editor' })).toBeDefined()
    await ui.press({ key: 'open-add:g1' })
    isOn = false
    expect(await crosses()).toBe(0)
    expect(await ui.find({ key: 'add-window' })).toBeDefined()
    await flip()
    expect(await ui.find({ key: 'add-window' })).toBeUndefined()
    await ui.unmount()
  })

  test(`Undo と Redo: 追加・更新・削除を 1 つずつ戻し、やり直す (${surface})`, async ($, on) => {
    const { store, all } = stand(on, GROUPS)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...PANE, surface })
    const canPress = async (key: string) => (await ui.find({ key })) !== undefined
    const cross = (id: string) =>
      surface === 'terminal'
        ? { key: `remove:${id}` }
        : { key: `remove:${id}`, link: { href: `https://compose.invalid/remove-${id}` } }
    expect([await canPress('undo'), await canPress('redo')]).toEqual([false, false])
    expect([(await ui.find({ key: 'travel:undo' }))?.text, (await ui.find({ key: 'travel:redo' }))?.text]).toEqual([
      '\u21A9\uFE0E',
      '\u21AA\uFE0E',
    ])

    await ui.press(mode('edit'))
    await ui.press(phrase(surface, 'a'))
    // 何も変えない更新は控えない
    await ui.press({ key: 'update' })
    expect(await canPress('undo')).toBe(false)
    await ui.input({ key: 'text:a:1', text: '変更後', kind: 'change' })
    await ui.press({ key: 'update' })
    await ui.press({ key: 'undo' })
    expect(all()).toEqual([A, B, C])
    // 開いている編集欄も戻した内容になる
    expect((await ui.find({ key: 'text:a:2' }))?.props.value).toBe(A.text)
    await ui.press({ key: 'redo' })
    expect(all()).toEqual([{ ...A, text: '変更後' }, B, C])

    await ui.press({ key: 'open-add:g1' })
    await ui.input({ key: 'new-label:1', text: '背景' })
    const added = all()
    await ui.press({ key: 'toggle-delete' })
    await ui.press(cross('a'))
    expect(all()).toEqual(added.slice(1))
    // 消した項目は元の位置に戻り、削除モードは続く
    await ui.press({ key: 'undo' })
    expect(all()).toEqual(added)
    expect(await canPress('remove:a')).toBe(true)
    await ui.press({ key: 'undo' })
    await ui.press({ key: 'undo' })
    expect(all()).toEqual([A, B, C])
    expect([await canPress('undo'), await canPress('redo')]).toEqual([false, true])
    for (let i = 0; i < 3; i++) {
      await ui.press({ key: 'redo' })
    }
    expect(all()).toEqual(added.slice(1))

    // 新しい変更をすると、やり直しの分は消える
    await ui.press({ key: 'undo' })
    await ui.press(cross('b'))
    expect(await canPress('redo')).toBe(false)

    // 他のセッションが変えた項目は上書きせず、知らせる
    await ui.press({ key: 'undo' })
    const other = (store.get('composerGroups') as Group[]).map(g => ({
      ...g,
      phrases: g.phrases.map(p => (p.label === '背景' ? { ...p, text: '他のセッション' } : p)),
    }))
    store.set('composerGroups', other)
    await ui.press({ key: 'undo' })
    expect(store.get('composerGroups')).toEqual(other)
    expect(await ui.find({ type: 'Text', text: /元に戻せませんでした/ })).toBeDefined()
    // その 1 つ前の変更には進める
    await ui.press({ key: 'undo' })
    expect(all()[0]).toEqual(A)
    await ui.unmount()
  })

  test(`Undo で戻せるのは直近の 10 件まで (${surface})`, async ($, on) => {
    const { all } = stand(on, GROUPS)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press(mode('edit'))
    await ui.press(phrase(surface, 'a'))
    for (let i = 1; i <= 12; i++) {
      await ui.input({ key: 'text:a:1', text: `${i} 回目`, kind: 'change' })
      await ui.press({ key: 'update' })
    }
    for (let i = 0; i < 10; i++) {
      await ui.press({ key: 'undo' })
    }
    expect(all()[0]?.text).toBe('2 回目')
    expect(await ui.find({ key: 'undo' })).toBeUndefined()
    await ui.unmount()
  })

  test(`編集: 開いている項目をもう一度押すと、選択が解除される (${surface})`, async ($, on) => {
    const { all } = stand(on, GROUPS)
    await $.session.start(START)
    const ui = await $.ui.mount({ ...PANE, surface })
    const fill = async () => (await ui.find({ key: 'cell:a' }))?.props.backgroundColor
    await ui.press(mode('edit'))
    await ui.press(phrase(surface, 'a'))
    expect(await fill()).toBe('#f2f53d')
    await ui.input({ key: 'text:a:1', text: '書きかけ', kind: 'change' })

    await ui.press(phrase(surface, 'a'))
    expect(await fill()).toBe('userMessageBackground')
    expect(await ui.find({ key: 'update' })).toBeUndefined()
    expect(await ui.find({ key: surface === 'vscode' ? 'editor-cover' : 'text-off' })).toBeDefined()
    expect(all()).toEqual([A, B, C])

    // 開き直すと、書きかけではなく保存済みの文が出る
    await ui.press(phrase(surface, 'a'))
    expect(await fill()).toBe('#f2f53d')
    expect((await ui.find({ key: 'text:a:2' }))?.props.value).toBe(A.text)
    await ui.unmount()
  })

  test(`作成: 黄色の枠と「選択」欄が出て、もう一度押すと消え、転送できる (${surface})`, async ($, on) => {
    stand(on, GROUPS)
    let box = ''
    let isRefusing = false
    on('prompt.read', () => ({ value: { text: box, cursor: box.length } }))
    on('prompt.fill', (_, e) => {
      if (isRefusing) {
        return { isFilled: false }
      }
      box = e.mode === 'append' ? box + e.text : e.text

      return { isFilled: true }
    })
    await $.session.start(START)
    const ui = await $.ui.mount({ ...PANE, surface })
    const border = async (id: string) => (await ui.find({ key: `cell:${id}` }))?.props.borderColor

    // VS Code では、選択に関係なく全項目分の場所を取り続ける
    const spacers = async () => [
      (await ui.find({ key: 'spacer:g1' }))?.text,
      (await ui.find({ key: 'spacer:g2' }))?.text,
    ]
    const reserved = await spacers()
    expect(reserved[0] !== undefined && reserved[1] !== undefined).toBe(surface === 'vscode')

    await ui.press(phrase(surface, 'c'))
    expect(await border('c')).toBe('#f2f53d')
    expect(await spacers()).toEqual(reserved)
    expect(await border('a')).toBe('promptBorder')
    expect((await ui.find({ key: 'picked:g2' }))?.text).toContain('確認')
    expect(await ui.find({ key: 'picked:g1' })).toBeUndefined()

    // 文が未設定の項目だけでは転送しない
    await ui.press({ key: 'transfer' })
    expect(box).toBe('')
    expect(await ui.find({ type: 'Text', text: /設定されていません/ })).toBeDefined()

    // 表示と同じ並びで入り、未設定の項目は除いたことを知らせる
    await ui.press(phrase(surface, 'b'))
    await ui.press(phrase(surface, 'a'))
    await ui.press({ key: 'transfer' })
    expect(box).toBe(`${A.text}\n\n${B.text}`)
    expect(await ui.find({ type: 'Text', text: /除外: 未設定/ })).toBeDefined()

    // もう一度押すと枠の色と下の表示が消える
    await ui.press(phrase(surface, 'b'))
    await ui.press(phrase(surface, 'c'))
    expect(await border('b')).toBe('promptBorder')
    expect(await ui.find({ key: 'item:b' })).toBeUndefined()
    expect(await ui.find({ key: 'picked:g2' })).toBeUndefined()

    // 書きかけのメッセージは残す
    box = '書きかけ'
    await ui.press({ key: 'transfer' })
    expect(box).toBe(`書きかけ\n\n${A.text}`)

    // 入らなかったときは、転送したとは言わない
    isRefusing = true
    await ui.press({ key: 'transfer' })
    expect(await ui.find({ type: 'Text', text: /転送しました/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /確認できませんでした/ })).toBeDefined()

    await ui.press(phrase(surface, 'a'))
    expect(await ui.find({ key: 'selection' })).toBeDefined()
    expect(await ui.find({ key: 'picked:g1' })).toBeUndefined()
    expect(await spacers()).toEqual(reserved)
    isRefusing = false
    box = ''
    await ui.press({ key: 'transfer' })
    expect(box).toBe('')
    expect(await ui.find({ type: 'Text', text: /選んでください/ })).toBeDefined()
    await ui.unmount()
  })
}

test('記号を含むボタン名も、そのまま表示して押せる', async ($, on) => {
  stand(on, [{ id: 'g1', label: '注意', phrases: [{ id: 'x', label: '[*_]1.', text: '文' }] }])
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'phrase:x' }))?.props.text).toContain('\\[\\*\\_\\]1\\.](https://compose.invalid/x)')
  expect(await ui.find({ type: 'Text', text: '[*_]1.' })).toBeDefined()
  await ui.press(phrase('vscode', 'x'))
  expect((await ui.find({ key: 'item:x' }))?.text).toBe('[*_]1.')
  await ui.unmount()
})

test('読めない記録は上書きせず、理由を出す', async ($, on) => {
  const broken = [{ id: 1 }]
  const { store } = stand(on, broken)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press(mode('edit'))
  expect(await ui.find({ type: 'Text', text: /読み込めませんでした/ })).toBeDefined()
  expect(store.get('composerGroups')).toEqual(broken)
  await ui.unmount()
})

test('左上に、幅が足りなければ折り返すタブを置き、表示中のパネルは文字だけにする', async ($, on) => {
  stand(on, GROUPS)
  await $.session.start(START)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ key: 'pane-tabs' }))?.props).toMatchObject({ flexWrap: 'wrap' })
    expect((await ui.find({ key: 'pane-tab:text-composer' }))?.type).toBe('Box')
    await ui.unmount()
  }
})

for (const [name, content, shown] of [
  ['初回に引き継いで保存する', JSON.stringify({ groups: GROUPS }), '目的'],
  ['読めなければ初期値で始めず、理由を出す', JSON.stringify({ groups: 'broken' }), '保存した文を読み込めませんでした'],
] as const) {
  test(`単独のプラグインだったときに保存した文は、${name}`, async ($, on) => {
    const { store } = stand(on, undefined, { HOME: '/home/me' })
    const dir = '/home/me/.claude/plugins/store'
    const file = 'text-composer_skills-dir-abc.json'
    on('fs.exists', (_, e) => ({ value: e.path === dir }))
    on('fs.list', (_, e) =>
      e.path === dir ? { value: [{ name: file, kind: 'file', size: 1, mtimeMs: 1, isLink: false }] } : { deny: 'ENOENT' },
    )
    on('fs.read', (_, e) => (e.path === `${dir}/${file}` ? { value: content } : { deny: 'ENOENT' }))
    await $.session.start(START)
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    expect(await ui.find({ type: 'Text', text: new RegExp(`^${shown}$`) })).toBeDefined()
    expect(store.get('composerGroups')).toEqual(shown === '目的' ? GROUPS : undefined)
    await ui.unmount()
  })
}

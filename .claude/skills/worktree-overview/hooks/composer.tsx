import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Change, Group, History, Mode, Phrase } from '../types'
import { DEFAULT_GROUPS } from './composer-defaults'

export const COMPOSER_PANE = 'text-composer'
export const COMPOSER_TITLE = '文作成'
// 設定した文は $.store に残し、次のセッションや他のセッションでも使う
const GROUPS_KEY = 'composerGroups'
// 文作成が単独のプラグインだったときの保存ファイルの名前の先頭
const OLD_STORE_PREFIX = 'text-composer_skills-dir-'
// Undo と Redo のボタンの文字。後ろの \uFE0E は、絵文字ではなく文字の形で描かせる指定
const UNDO_MARK = '\u21A9\uFE0E'
const REDO_MARK = '\u21AA\uFE0E'
// Undo で戻せる回数
const HISTORY_LIMIT = 10

const groups = atom({ plugin: 'worktree-overview', key: 'composerGroups' } as const, [], { shape: 'groups-1' })
const mode = atom({ plugin: 'worktree-overview', key: 'composerMode' } as const, 'compose')
const editing = atom({ plugin: 'worktree-overview', key: 'composerEditing' } as const, null, { shape: 'editing-2' })
const adding = atom({ plugin: 'worktree-overview', key: 'composerAdding' } as const, { groupId: null, rev: 0, error: null }, { shape: 'adding-1' })
const deleting = atom({ plugin: 'worktree-overview', key: 'composerDeleting' } as const, false)
const history = atom({ plugin: 'worktree-overview', key: 'composerHistory' } as const, { undo: [], redo: [] }, { shape: 'history-1' })
const picked = atom({ plugin: 'worktree-overview', key: 'composerPicked' } as const, [])
const notice = atom({ plugin: 'worktree-overview', key: 'composerNotice' } as const, null, { shape: 'notice-1' })

const MODES: { mode: Mode; label: string }[] = [
  { mode: 'compose', label: '作成' },
  { mode: 'edit', label: '編集' },
]

// 帯と塗りの色。明るい色なので、テーマによらず上の文字は黒にする
const GREEN = '#afdc9b'
const RED = '#f4aaaa'
const BLUE = '#a9bfee'
const YELLOW = '#f2f53d'
const ON_COLOR = '#000000'
const BLACK = '#000000'
// 削除モードで、ボタンの右上の角に重ねる丸い「×」
const CROSS_SIZE = 18
const CROSS = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="${CROSS_SIZE}" height="${CROSS_SIZE}"><circle cx="9" cy="9" r="8.3" fill="#ececec" stroke="#555555" stroke-width="1.2"/><path d="M6.3 6.3l5.4 5.4M11.7 6.3l-5.4 5.4" stroke="#000000" stroke-width="1.8"/></svg>`
// 使えない状態の部分にかける灰色。半透明なので、明るいテーマでも暗いテーマでもなじむ
const GRAY_OUT = '#80808055'
// 場所だけを取り、目には見えないものの色
const CLEAR = '#00000000'

// 見出しの帯の色。ここに無い見出しは緑にする
const GROUP_COLORS: Record<string, string> = { cautions: RED, tests: GREEN }
const colorOf = (g: Group) => GROUP_COLORS[g.id] ?? GREEN

// Markdown として解釈される記号を打ち消し、ボタン名をそのまま読み上げられるようにする
const escapeMarkdown = (text: string) => text.replace(/[!-/:-@[-`{-~]/g, '\\$&')
// 文字の上に重ねる、見えないリンク。VS Code はリンクの文字を必ず青で描くので、
// 先頭に改行を並べて文字をマスの外に押し出し、押せる範囲だけをマスの中に残す。
// リンク先は押された項目を見分けるためのもの。.invalid は実在しないので、どこにもつながらない
const coverLink = (id: string, label: string) =>
  `[${'\\\n'.repeat(12)}${escapeMarkdown(label)}](https://compose.invalid/${encodeURIComponent(id)})`

// 開いている項目の、まだ更新していない入力。1 文字ごとに描き直すと
// 日本語の変換中に入力欄を触ることになるので、$.state には置かない
let draft: { label?: string; text?: string } = {}
// 追加ウインドウの入力。$.state に置かない理由は draft と同じ
let entry = { label: '', text: '' }

const say = ($: EngineInterface, text: string, isError = false) => update($, notice, () => ({ text, isError }))

const isPhrase = (one: unknown): one is Phrase => {
  const p = one as Partial<Phrase> | null

  return typeof p?.id === 'string' && typeof p.label === 'string' && typeof p.text === 'string'
}

const isGroup = (one: unknown): one is Group => {
  const g = one as Partial<Group> | null

  return typeof g?.id === 'string' && typeof g.label === 'string' && Array.isArray(g.phrases) && g.phrases.every(isPhrase)
}

// 文作成が単独のプラグインだったときに保存した文。$.store はプラグインごとに分かれているので、ファイルから読む。
// 無ければ undefined を返す。あるのに読めないときは、初期値で始めてしまわないように例外のまま止める
async function readOldGroups($: EngineInterface): Promise<unknown> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  const dir = `${home}/.claude/plugins/store`
  if (!home || !(await $.fs.exists(dir))) {
    return undefined
  }
  const [newest] = (await $.fs.list(dir))
    .filter(f => f.kind === 'file' && f.name.startsWith(OLD_STORE_PREFIX) && f.name.endsWith('.json'))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)

  return newest && (JSON.parse(await $.fs.read(`${dir}/${newest.name}`)) as { groups?: unknown }).groups
}

// 他のセッションが更新した分も拾うため、表示を切り替えるたびに読み直す
async function loadGroups($: EngineInterface): Promise<Group[]> {
  const saved = await $.store.get(GROUPS_KEY)
  const stored = saved === undefined ? await readOldGroups($) : saved
  const list = stored === undefined ? DEFAULT_GROUPS : stored
  // 読めない記録を初期値で上書きして、設定した文を消してしまわないように止める
  if (!Array.isArray(list) || !list.every(isGroup)) {
    throw new Error('保存した文を読み込めませんでした')
  }
  if (saved === undefined && stored !== undefined) {
    await $.store.set(GROUPS_KEY, list)
  }
  await update($, groups, () => list)

  return list
}

async function saveGroups($: EngineInterface, change: (list: Group[]) => Group[]) {
  const list = change(await loadGroups($))
  await $.store.set(GROUPS_KEY, list)
  await update($, groups, () => list)
}

// 続けて押されても、前の変更が終わってから次を始める
let lastChange: Promise<unknown> = Promise.resolve()
function inOrder<T>(work: () => Promise<T>): Promise<T> {
  const done = lastChange.then(work)
  lastChange = done.catch(() => undefined)

  return done
}

const isSame = (a: Phrase, b: Phrase) => a.id === b.id && a.label === b.label && a.text === b.text

// 変更を 1 つ保存する。保存した文は全セッションで共通なので、全体を控えた状態に置き換えず、対象の項目だけを変える。
// 対象が before のとおりでなければ（他のセッションが変えていたら）、何もせずに false を返す
async function applyChange($: EngineInterface, { groupId, index, before, after }: Change): Promise<boolean> {
  const list = await loadGroups($)
  const phrases = list.find(g => g.id === groupId)?.phrases
  const id = (before ?? after)?.id
  const now = phrases?.find(p => p.id === id)
  if (!phrases || (before ? !now || !isSame(now, before) : now)) {
    return false
  }
  const rest = phrases.filter(p => p.id !== id)
  const at = now ? phrases.indexOf(now) : index
  const changed = after ? [...rest.slice(0, at), after, ...rest.slice(at)] : rest
  await saveGroups($, () => list.map(g => (g.id === groupId ? { ...g, phrases: changed } : g)))
  if (!after) {
    await update($, picked, ids => ids.filter(one => one !== id))
  }

  return true
}

// 今の保存内容から変更を決めて保存し、Undo で戻せるように控える。対象が無ければ null を返す
const makeChange = ($: EngineInterface, decide: (list: Group[]) => Change | null) =>
  inOrder(async () => {
    const change = decide(await loadGroups($))
    if (!change || !(await applyChange($, change))) {
      return null
    }
    const { before, after } = change
    // 何も変えずに【更新】を押しただけの分は控えない
    if (!before || !after || !isSame(before, after)) {
      await update($, history, old => ({ undo: [...old.undo, change].slice(-HISTORY_LIMIT), redo: [] }))
    }

    return change
  })

// id の項目に対する変更を作る
const changeOf = (list: Group[], id: string, to: (p: Phrase) => Phrase | null): Change | null => {
  for (const g of list) {
    const index = g.phrases.findIndex(p => p.id === id)
    const before = g.phrases[index]
    if (before) {
      return { groupId: g.id, index, before, after: to(before) }
    }
  }

  return null
}

const describe = ({ before, after }: Change) =>
  `「${(after ?? before)?.label ?? ''}」の${before && after ? '更新' : after ? '追加' : '削除'}`

const travel = ($: EngineInterface, direction: keyof History) =>
  inOrder(async () => {
    const isUndo = direction === 'undo'
    const change = (await read($, history))[direction].at(-1)
    if (!change) {
      return
    }
    const isApplied = await applyChange($, isUndo ? { ...change, before: change.after, after: change.before } : change)
    // 反映できなかった変更は捨てる。残すと、それより前の変更に進めなくなる
    await update($, history, old => {
      const moved = isApplied ? [change] : []

      return isUndo
        ? { undo: old.undo.slice(0, -1), redo: [...old.redo, ...moved] }
        : { undo: [...old.undo, ...moved], redo: old.redo.slice(0, -1) }
    })
    await closeAdding($)
    if (!isApplied) {
      await say($, `${describe(change)}は、他のセッションで内容が変わったため${isUndo ? '元に戻せません' : 'やり直せません'}でした`, true)

      return
    }
    // 編集欄で開いている項目なら、戻した内容で入力欄を作り直す
    if ((await read($, editing))?.id === (change.before ?? change.after)?.id) {
      draft = {}
      await update($, editing, old => old && { ...old, rev: old.rev + 1 })
    }
    await say($, `${describe(change)}を${isUndo ? '元に戻しました' : 'やり直しました'}`)
  })

// 失敗したら、黙って終わらずパネルに理由を出す
async function attempt($: EngineInterface, work: () => Promise<void>) {
  try {
    await work()
  } catch (error) {
    await say($, error instanceof Error ? error.message : String(error), true)
  }
}

async function closeAdding($: EngineInterface) {
  await update($, adding, old => ({ ...old, groupId: null, error: null }))
}

// 項目の選択は解除し、編集欄を空にする
async function openAdding($: EngineInterface, groupId: string) {
  await loadGroups($)
  draft = {}
  entry = { label: '', text: '' }
  await update($, deleting, () => false)
  await update($, notice, () => null)
  await update($, editing, old => old && { ...old, id: '' })
  await update($, adding, old => ({ groupId, rev: old.rev + 1, error: null }))
}

// 見出しの最後に足す。失敗の理由は、パネルの下端ではなくウインドウの中に出す
async function submitAdding($: EngineInterface) {
  const { groupId } = await read($, adding)
  if (groupId === null) {
    return
  }
  const fail = (error: string) => update($, adding, old => ({ ...old, error }))
  const phrase = { id: crypto.randomUUID(), label: entry.label.trim(), text: entry.text }
  if (phrase.label === '') {
    await fail('ボタン名を入力してください')

    return
  }
  try {
    await makeChange($, list => {
      const group = list.find(g => g.id === groupId)
      if (!group) {
        throw new Error('追加先の見出しが見つかりませんでした')
      }

      return { groupId, index: group.phrases.length, before: null, after: phrase }
    })
  } catch (error) {
    await fail(error instanceof Error ? error.message : String(error))

    return
  }
  await closeAdding($)
  await say($, `「${phrase.label}」を追加しました`)
}

async function showMode($: EngineInterface, next: Mode) {
  await closeAdding($)
  await update($, deleting, () => false)
  await update($, notice, () => null)
  await update($, mode, () => next)
  await loadGroups($)
}

// 開いている項目をもう一度押すと、選択を解除して入力欄を空にする。更新していない入力は捨てる
async function togglePhraseEditor($: EngineInterface, id: string) {
  await closeAdding($)
  await loadGroups($)
  draft = {}
  await update($, notice, () => null)
  await update($, editing, old => (old?.id === id ? { ...old, id: '' } : { id, rev: (old?.rev ?? 0) + 1 }))
}

async function updatePhrase($: EngineInterface, id: string) {
  const { text } = draft
  const label = draft.label?.trim()
  if (label === '') {
    await say($, 'ボタン名を入力してください', true)

    return
  }
  const isFound = await makeChange($, list => changeOf(list, id, p => ({ ...p, label: label ?? p.label, text: text ?? p.text })))
  await say($, isFound ? '更新しました' : '他のセッションで削除されたため、更新できませんでした', !isFound)
}

async function togglePhrase($: EngineInterface, id: string) {
  await update($, notice, () => null)
  await update($, picked, ids => (ids.includes(id) ? ids.filter(one => one !== id) : [...ids, id]))
}

// 削除モードでは「×」だけを押せるようにするため、項目の選択を解除し、追加ウインドウは閉じる
async function toggleDeleting($: EngineInterface) {
  await loadGroups($)
  await closeAdding($)
  draft = {}
  await update($, editing, old => old && { ...old, id: '' })
  await update($, notice, () => null)
  await update($, deleting, on => !on)
}

// 保存した文からも消す
async function removePhrase($: EngineInterface, id: string) {
  const change = await makeChange($, list => changeOf(list, id, () => null))
  if (change) {
    await say($, `「${change.before?.label}」を削除しました`)
  }
}

// 選んだ項目だけを残した見出し。並びは上のボタンと同じ
const pickedGroups = (list: Group[], ids: string[]) =>
  list.map(g => ({ ...g, phrases: g.phrases.filter(p => ids.includes(p.id)) })).filter(g => g.phrases.length > 0)

// このパネルを開いているセッションのメッセージ欄に入れる。送信はしない
async function transfer($: EngineInterface) {
  const chosen = pickedGroups(await loadGroups($), await read($, picked)).flatMap(g => g.phrases)
  if (chosen.length === 0) {
    await say($, '転送する項目を選んでください', true)

    return
  }
  const filledIn = chosen.filter(p => p.text.trim() !== '')
  const blank = chosen.filter(p => p.text.trim() === '').map(p => p.label)
  if (filledIn.length === 0) {
    await say($, '選んだ項目に文が設定されていません。【編集】で設定してください', true)

    return
  }
  // 書きかけのメッセージは消さず、その後ろに足す
  const body = filledIn.map(p => p.text.trimEnd()).join('\n\n')
  const isEmptyBox = (await $.prompt.read()).text.trim() === ''
  const filled = await $.prompt.fill(isEmptyBox ? { text: body } : { text: `\n\n${body}`, mode: 'append' })
  if (filled.isFilled) {
    await say($, `メッセージ欄に転送しました${blank.length > 0 ? `（文が未設定のため除外: ${blank.join('、')}）` : ''}`)
  } else if (filled.refusal === 'dialog') {
    await say($, '確認の表示が開いているため転送できませんでした。閉じてからもう一度押してください', true)
  } else {
    await say($, `転送を確認できませんでした。メッセージ欄を確かめてください（${filled.refusal ?? '原因不明'}）`, true)
  }
}

// セッションの開始時に呼ぶ
export async function startComposer($: EngineInterface) {
  await $.command.register({ name: 'compose', description: '文作成のパネルを開く' })
  await attempt($, async () => void (await loadGroups($)))
  void $.ui.open({ id: COMPOSER_PANE, title: COMPOSER_TITLE })
}

export const registerComposer = (on: Parameters<Register>[0]) => {
  on('command.run', { command: 'compose' }, async $ => {
    await attempt($, async () => void (await loadGroups($)))
    await $.ui.open({ id: COMPOSER_PANE, title: COMPOSER_TITLE })

    return { text: '文作成を開きました。' }
  })

  on('ui.render', { component: 'Pane', requestId: COMPOSER_PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Button, Input, Markdown, Text } = ui
    const list = await read($, groups)
    const nowMode = await read($, mode)
    const nowEditing = await read($, editing)
    const nowAdding = await read($, adding)
    const isDeleting = await read($, deleting)
    const nowHistory = await read($, history)
    const pickedIds = await read($, picked)
    const nowNotice = await read($, notice)

    const isEdit = nowMode === 'edit'
    const target = isEdit ? list.flatMap(g => g.phrases).find(p => p.id === nowEditing?.id) : undefined
    const chosen = isEdit ? [] : pickedGroups(list, pickedIds)
    const addingAt = isEdit ? list.findIndex(g => g.id === nowAdding.groupId) : -1

    // 段の間隔。gap の "sm" などは縦には効かないので数で指定する。ターミナルは 1 行単位でしか空けられないため詰める
    const rowGap = e.surface === 'terminal' ? 0 : 0.6
    const inset = e.surface === 'terminal' ? 0 : 0.25
    // ターミナルは絵を描けず、1 行単位でしかずらせないので、「×」を角に重ねずにマスの中に置く
    const hasBadge = isDeleting && 'Svg' in ui
    // マスを下げる高さ。その分だけ段の間隔と余白を詰め、切り替えても全体が上下に動かないようにする
    const BADGE_RISE = 0.5

    const band = (label: string, color: string, isLarge: boolean, isSpacer = false) => (
      <Box borderStyle="single" borderColor={isSpacer ? CLEAR : 'promptBorder'} backgroundColor={isSpacer ? undefined : color} paddingX={1} paddingY={isLarge ? inset : 0} flexShrink={0}>
        <Text bold={isLarge} color={isSpacer ? CLEAR : ON_COLOR}>
          {label}
        </Text>
      </Box>
    )

    // 【作成】【編集】の切り替え。青く塗られる【転送】と見分けられるよう、表示中の側は開いている項目と同じ
    // 黄色で塗り、もう片方は塗りの無いボタンにする。表示中の側は押す必要が無いので文字だけを置く
    const tab = (m: { mode: Mode; label: string }) =>
      m.mode === nowMode ? (
        <Box key={`tab:${m.mode}`} borderStyle="round" borderColor={YELLOW} backgroundColor={YELLOW} paddingX={1}>
          <Text bold color={ON_COLOR}>
            {m.label}
          </Text>
        </Box>
      ) : (
        <Box key={`tab:${m.mode}`}>
          <Button key={`mode:${m.mode}`} dimColor onPress={() => attempt($, () => showMode($, m.mode))}>
            {m.label}
          </Button>
        </Box>
      )

    // 大きさ 0 の箱を文字の右上に置き、リンクを左下へはみ出させて文字に重ねる。
    // 後に書いたものほど手前になるので、文字より後に置く
    const cover = (key: string, id: string, label: string, press: () => Promise<void>) => (
      <Box flexDirection="row" flexWrap="nowrap" justifyContent="flex-end" alignItems="flex-start" flexShrink={0} width={0} height={0}>
        <Box flexShrink={0}>
          <Markdown key={key} text={coverLink(id, label)} onLinkPress={press} />
        </Box>
      </Box>
    )

    // 削除モードの切り替え。入っている間は赤く塗り、もう一度押すと抜ける
    const toggleDelete = () => attempt($, () => toggleDeleting($))
    const deleteSwitch = !isDeleting ? (
      <Box key="delete-mode">
        <Button key="toggle-delete" dimColor onPress={toggleDelete}>
          削除モード
        </Button>
      </Box>
    ) : e.surface === 'terminal' ? (
      <Box key="delete-mode" borderStyle="round" borderColor={RED} paddingX={1}>
        <Button key="toggle-delete" plain onPress={toggleDelete}>
          削除モード
        </Button>
      </Box>
    ) : (
      <Box key="delete-mode" flexDirection="row" flexWrap="nowrap" borderStyle="round" borderColor={RED} backgroundColor={RED} paddingX={1} overflow="hidden">
        <Text bold color={ON_COLOR}>
          削除モード
        </Text>
        {cover('toggle-delete', 'delete-mode', '削除モード', toggleDelete)}
      </Box>
    )

    // 戻す（やり直す）ものが無い間は、押せないことが分かるように薄い文字だけを置く
    const travelButton = (direction: keyof History, label: string) =>
      nowHistory[direction].length > 0 ? (
        <Box key={`travel:${direction}`}>
          <Button key={direction} onPress={() => attempt($, () => travel($, direction))}>
            {label}
          </Button>
        </Box>
      ) : (
        <Box key={`travel:${direction}`} borderStyle={e.surface === 'terminal' ? undefined : 'round'} borderColor="promptBorder" paddingX={1}>
          <Text color="subtle">{label}</Text>
        </Box>
      )

    // ボタン自体の背景は変えられないので、枠と塗りはマスの側に描く。マスの幅は文字の分だけにする。
    // 【編集】で開いている項目は、黄色の上に黒い文字を置く
    const cell = (p: Phrase) => {
      const remove = () => attempt($, () => removePhrase($, p.id))
      const isOpen = p.id === target?.id
      const isPicked = !isEdit && pickedIds.includes(p.id)
      const press = () => attempt($, () => (isEdit ? togglePhraseEditor($, p.id) : togglePhrase($, p.id)))

      const box = (
        <Box
          key={`cell:${p.id}`}
          flexDirection="row"
          flexWrap="nowrap"
          marginTop={hasBadge ? BADGE_RISE : undefined}
          borderStyle="single"
          borderColor={isPicked ? YELLOW : 'promptBorder'}
          backgroundColor={isOpen ? YELLOW : 'userMessageBackground'}
          paddingX={1}
          flexShrink={1}
          minWidth={0}
          overflow="hidden"
        >
          {e.surface === 'terminal' && !isDeleting ? (
            <Button key={`phrase:${p.id}`} plain onPress={press}>
              {isOpen ? <Text color={ON_COLOR}>{p.label}</Text> : p.label}
            </Button>
          ) : (
            <Box paddingY={inset}>
              <Text color={isOpen ? ON_COLOR : undefined}>{p.label}</Text>
            </Box>
          )}
          {/* VS Code のボタンは枠が残り、文字の色も変えられないので使わない */}
          {e.surface !== 'terminal' && !isDeleting && cover(`phrase:${p.id}`, p.id, p.label, press)}
          {isDeleting && e.surface === 'terminal' && (
            <Box key={`cross:${p.id}`} marginLeft={1} flexShrink={0}>
              <Button key={`remove:${p.id}`} dimColor onPress={remove}>
                ×
              </Button>
            </Box>
          )}
        </Box>
      )
      if (!('Svg' in ui) || !hasBadge) {
        return box
      }
      const { Svg } = ui

      // 位置は指定できないので、マスを下げて空けた分と、右隣の細い箱の分だけ「×」を角からはみ出させる
      return (
        <Box key={`slot:${p.id}`} flexDirection="row" flexWrap="nowrap" alignItems="flex-start" flexShrink={1} minWidth={0}>
          {box}
          <Box flexDirection="row" flexWrap="nowrap" justifyContent="flex-end" alignItems="flex-start" flexShrink={0} width={1.1} height={0}>
            <Box key={`cross:${p.id}`} flexDirection="row" flexWrap="nowrap" justifyContent="flex-end" alignItems="flex-start" flexShrink={0} width={3} height={1.1} overflow="hidden">
              <Svg source={CROSS} alt="×" width={CROSS_SIZE} height={CROSS_SIZE} />
              {cover(`remove:${p.id}`, `remove-${p.id}`, `${p.label}を削除`, remove)}
            </Box>
          </Box>
        </Box>
      )
    }

    // 【編集】の見出し。帯の中の右端に、追加ウインドウを開く「+」を置く。
    // ボタン自体の背景は変えられないので、黒い箱に入れて帯の色と見分けられるようにする
    const editHeader = (g: Group) => (
      <Box
        key={`header:${g.id}`}
        flexDirection="row"
        flexWrap="nowrap"
        justifyContent="space-between"
        alignItems="center"
        borderStyle="single"
        borderColor="promptBorder"
        backgroundColor={colorOf(g)}
        paddingX={1}
        flexShrink={0}
      >
        <Box paddingY={inset}>
          <Text bold color={ON_COLOR}>
            {g.label}
          </Text>
        </Box>
        <Box key={`plus:${g.id}`} backgroundColor={BLACK} borderStyle={e.surface === 'terminal' ? undefined : 'round'} borderColor={BLACK} flexShrink={0}>
          <Button key={`open-add:${g.id}`} dimColor onPress={() => attempt($, () => openAdding($, g.id))}>
            +
          </Button>
        </Box>
      </Box>
    )

    const addWindow = (g: Group) => (
      <Box
        key="add-window"
        flexDirection="column"
        flexShrink={0}
        // 重ねる側の箱は幅が 0 なので、割合ではなく文字数で決める。引いているのは余白と枠の分
        width={e.surface === 'terminal' ? undefined : Math.max(20, Math.min(e.props.bodyColumns - 8, 64))}
        marginX={1}
        rowGap={rowGap}
        padding={1}
        borderStyle="round"
        borderColor="text"
        backgroundColor="background"
      >
        <Text bold>{`「${g.label}」に項目を追加`}</Text>
        <Input
          key={`new-label:${nowAdding.rev}`}
          label="ボタン名"
          value={entry.label}
          autoFocus
          submitLabel={e.surface === 'terminal' ? '追加' : undefined}
          onInput={value => {
            entry.label = value
          }}
          onSubmit={value => {
            entry.label = value

            return submitAdding($)
          }}
        />
        <Input
          key={`new-text:${nowAdding.rev}`}
          value={entry.text}
          placeholder="転送する文（改行は Shift+Enter、後から設定も可）"
          rows={6}
          submitLabel={e.surface === 'terminal' ? '追加' : undefined}
          onInput={value => {
            entry.text = value
          }}
          onSubmit={value => {
            entry.text = value

            return submitAdding($)
          }}
        />
        {nowAdding.error !== null && <Text color="error">{nowAdding.error}</Text>}
        <Box flexDirection="row" justifyContent="flex-end" gap="sm">
          <Button key="cancel-add" dimColor onPress={() => attempt($, () => closeAdding($))}>
            キャンセル
          </Button>
          <Button key="submit-add" variant="primary" onPress={() => attempt($, () => submitAdding($))}>
            追加
          </Button>
        </Box>
      </Box>
    )

    const header = (g: Group) => (isEdit ? editHeader(g) : band(g.label, colorOf(g), true))

    const body = (g: Group) => (
      <Box key={`body:${g.id}`} flexDirection="column" rowGap={rowGap} padding={1} paddingTop={hasBadge ? 1 - BADGE_RISE : undefined}>
        {/* 1 行に入る分だけ並べ、入らない分は次の行に送る */}
        <Box key="phrases" flexDirection="row" flexWrap="wrap" alignItems="stretch" columnGap={hasBadge ? 0.4 : 1} rowGap={hasBadge ? rowGap - BADGE_RISE : rowGap}>
          {g.phrases.map(cell)}
        </Box>
      </Box>
    )

    const section = (g: Group) => (
      <Box key={`group:${g.id}`} flexDirection="column" flexShrink={0}>
        {header(g)}
        {body(g)}
      </Box>
    )

    // 「選択」欄の中身。isSpacer は、同じ大きさの場所だけを取る透明な下敷き
    const pickedRows = (shown: Group[], isSpacer: boolean) =>
      shown.map(g => (
        <Box key={`${isSpacer ? 'spacer' : 'picked'}:${g.id}`} flexDirection="column" flexShrink={0}>
          {band(g.label, colorOf(g), false, isSpacer)}
          <Box flexDirection="row" flexWrap="wrap" gap="sm" padding={1}>
            {g.phrases.map(p => (
              <Box
                key={`${isSpacer ? 'space' : 'item'}:${p.id}`}
                borderStyle="single"
                borderColor={isSpacer ? CLEAR : 'text'}
                backgroundColor={isSpacer ? undefined : 'userMessageBackground'}
                paddingX={2}
              >
                <Text color={isSpacer ? CLEAR : undefined}>{p.label}</Text>
              </Box>
            ))}
          </Box>
        </Box>
      ))

    // 【編集】の入力欄は、項目を選んでいなくても常に出す。選んでいるかどうかで大きさが変わらないように、
    // VS Code では同じ部品を置いたまま、灰色の膜をかぶせて押せなくする
    const editorId = target?.id ?? 'none'
    const editorRev = nowEditing?.rev ?? 0
    const save = () =>
      attempt($, async () => {
        if (target) {
          await updatePhrase($, target.id)
        } else {
          await say($, '編集する項目を上のボタンから選んでください', true)
        }
      })
    const fields = (
      <Box key="fields" flexDirection="column" rowGap={rowGap}>
        <Input
          key={`text:${editorId}:${editorRev}`}
          value={target ? (draft.text ?? target.text) : ''}
          placeholder={target ? '転送する文（改行は Shift+Enter）' : '上のボタンから編集する項目を選んでください'}
          rows={10}
          // VS Code では submitLabel を付けると「更新」が二重に並ぶ
          submitLabel={e.surface === 'terminal' ? '更新' : undefined}
          onInput={value => {
            draft.text = value
          }}
          onSubmit={value => {
            draft.text = value

            return save()
          }}
        />
        <Input
          key={`label:${editorId}:${editorRev}`}
          label="ボタン名"
          value={target ? (draft.label ?? target.label) : ''}
          submitLabel={e.surface === 'terminal' ? '更新' : undefined}
          onInput={value => {
            draft.label = value
          }}
          onSubmit={value => {
            draft.label = value

            return save()
          }}
        />
        <Box flexDirection="row" justifyContent="flex-end">
          {target ? (
            <Button key="update" variant="primary" onPress={save}>
              更新
            </Button>
          ) : (
            <Button key="update-off" dimColor onPress={save}>
              更新
            </Button>
          )}
        </Box>
      </Box>
    )
    // ターミナルは膜を重ねられないので、同じ行数の文字だけを置く
    const fieldsOff = (
      <Box key="fields-off" flexDirection="column">
        <Box key="text-off" height={10}>
          <Text color="subtle">上のボタンから編集する項目を選んでください</Text>
        </Box>
        <Text color="subtle">ボタン名</Text>
        <Box flexDirection="row" justifyContent="flex-end">
          <Box key="update-off">
            <Text color="subtle">更新</Text>
          </Box>
        </Box>
      </Box>
    )
    const isCovered = !target && e.surface !== 'terminal'
    const editor = (
      <Box key="editor" flexDirection="row" flexWrap="nowrap" flexShrink={0} margin={1} overflow={isCovered ? 'hidden' : undefined}>
        {/* width="100%" にすると、余白と枠の分だけ右にはみ出すので、残りの幅を埋めさせる */}
        <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0} padding={1} borderStyle="single" borderColor="promptBorder">
          {!target && e.surface === 'terminal' ? fieldsOff : fields}
        </Box>
        {isCovered && (
          // 大きさ 0 の箱から左下へはみ出させて重ねる。大きめに作り、はみ出た分は切り取る
          <Box key="editor-cover" flexDirection="row" flexWrap="nowrap" justifyContent="flex-end" alignItems="flex-start" flexShrink={0} width={0} height={0}>
            <Box flexShrink={0} width={400} height={60} backgroundColor={GRAY_OUT} />
          </Box>
        )}
      </Box>
    )

    // 見出しより下の部分
    const tail = (
      <Box key="tail" flexDirection="column" flexGrow={1}>
        {/* 下の設定欄をパネルの下端に寄せる */}
        <Box key="filler" flexGrow={1} />

        {nowNotice && (
          <Box paddingX={1}>
            <Text color={nowNotice.isError ? 'error' : undefined} dimColor={!nowNotice.isError}>
              {nowNotice.text}
            </Text>
          </Box>
        )}

        {isEdit && editor}

        {!isEdit && (
          <Box key="selection" flexDirection="column" flexShrink={0} margin={1} borderStyle="single" borderColor="promptBorder">
            {band('選択', BLUE, false)}
            {e.surface === 'terminal' ? (
              pickedRows(chosen, false)
            ) : (
              // VS Code では枠の中だけをスクロールできないので、全項目を選んだときの大きさを透明な下敷きで
              // 常に確保し、高さ 0 の箱からはみ出させた選択中の項目をその上に重ねる
              <Box key="selection-body" flexDirection="column">
                <Box flexDirection="column" height={0}>
                  <Box flexDirection="column" flexShrink={0}>
                    {pickedRows(chosen, false)}
                  </Box>
                </Box>
                {pickedRows(list.filter(g => g.phrases.length > 0), true)}
              </Box>
            )}
            <Box flexDirection="row" justifyContent="flex-end" padding={0.5} borderStyle="single" borderColor="promptBorder">
              <Button key="transfer" variant="primary" onPress={() => attempt($, () => transfer($))}>
                転送
              </Button>
            </Box>
          </Box>
        )}
      </Box>
    )

    // 追加ウインドウを開いた見出しと、それより下。ターミナルでは重ねずに、見出しとボタンの間に開く。
    // VS Code では position が効かず、後に書いたものほど手前に描かれるので、下にある見出しも編集欄もまとめて
    // 1 つの箱に入れ、その後に書いた大きさ 0 の箱からウインドウを左下へはみ出させて重ねる
    const sectionsWithWindow = (g: Group, below: Group[]) =>
      e.surface === 'terminal' ? (
        <Box key="adding" flexDirection="column" flexGrow={1}>
          {header(g)}
          {addWindow(g)}
          {body(g)}
          {below.map(section)}
          {tail}
        </Box>
      ) : (
        <Box key="adding" flexDirection="column" flexGrow={1}>
          {header(g)}
          <Box flexDirection="row" flexWrap="nowrap" flexGrow={1}>
            <Box key="under-window" flexDirection="column" width="100%" flexShrink={0}>
              {body(g)}
              {below.map(section)}
              {tail}
            </Box>
            <Box key="add-layer" flexDirection="row" flexWrap="nowrap" justifyContent="flex-end" alignItems="flex-start" flexShrink={0} width={0} height={0}>
              {addWindow(g)}
            </Box>
          </Box>
        </Box>
      )

    return (
      <Box flexDirection="column" rowGap={rowGap} minHeight={e.props.scroll.bodyRows}>
        {/* ヘッダーのタブは VS Code 側が右半分に置き、幅が狭いと隠れる。位置を変えられないので、本文の左上にも並べる */}
        <Box key="pane-tabs" flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={1} flexShrink={0}>
          {await $.ui.render({ plugin: 'worktree-overview', component: 'paneTabs', props: { current: COMPOSER_PANE } })}
        </Box>

        {/* 幅が足りないときは、入らない分を次の行に送る */}
        <Box flexDirection="row" flexWrap="wrap" justifyContent="space-between" alignItems="center" columnGap={1} rowGap={rowGap} flexShrink={0}>
          <Box flexDirection="row" flexWrap="nowrap" alignItems="center" gap="sm">
            {MODES.map(tab)}
          </Box>
          <Box key="tools" flexDirection="row" flexWrap="nowrap" alignItems="center" gap="sm">
            {deleteSwitch}
            {travelButton('undo', UNDO_MARK)}
            {travelButton('redo', REDO_MARK)}
          </Box>
          <Box key="current-mode" borderStyle="round" borderColor="promptBorder" paddingX={2}>
            <Text color="red" bold>
              {MODES.find(m => m.mode === nowMode)?.label}
            </Text>
          </Box>
        </Box>

        <Box flexDirection="column" flexGrow={1} borderStyle="single" borderColor="promptBorder">
          {(addingAt < 0 ? list : list.slice(0, addingAt)).map(section)}
          {list.slice(addingAt, addingAt + 1).map(g => sectionsWithWindow(g, list.slice(addingAt + 1)))}
          {addingAt < 0 && tail}
        </Box>
      </Box>
    )
  })
}

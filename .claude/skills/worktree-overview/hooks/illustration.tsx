import { atom, read, update } from 'claude-code'
import type { Child, EngineInterface, Register } from 'claude-code'

import type { IllustrationEditor, IllustrationItem, IllustrationShape } from '../types'

// イラスト作成のパネル。VS Code はキャンバス上のクリックやドラッグをプラグインに渡さないので、
// 図形を描くのはブラウザのページ（canvas/）で行い、結果をこのパネルのキャンバスに出す。
// パネルの図形のボタンは、その図形を選んだ状態でページを開く。
// 図形の一覧はここが持つ。ページの操作を受けて書き換え、そのたびに全体をページへ送り返す。
// パネルのキャンバスは描き直しを減らすため、ページの「表示を更新」を押したときと一定時間ごとにだけ反映する

export const ILLUSTRATION_PANE = 'illustration'
export const ILLUSTRATION_TITLE = 'イラスト作成'

const WIDTH = 1240
const HEIGHT = 660
// 図形とキャンバスの端の間に空ける長さ。枠線が切れないようにする
const EDGE = 2
// 図形の幅と高さの下限。ページでは、これより短いドラッグは描かなかったことにする
const MIN_SIZE = 8
// 大きさを記録していない、以前の版で載せた図形の大きさ
const OLD_SIZE = 84
// ブラウザでの配置を、パネルのキャンバスに自動で反映する間隔
export const PUBLISH_MS = 5 * 60_000

const shown = atom({ plugin: 'worktree-overview', key: 'illustrationShown' } as const, { items: [], at: 0 })
const CLOSED: IllustrationEditor = { status: 'closed', text: '' }
const items = atom({ plugin: 'worktree-overview', key: 'illustrationItems' } as const, [])
const editor = atom({ plugin: 'worktree-overview', key: 'illustrationEditor' } as const, CLOSED)

// VS Code のボタンは文字しか描けないので、ツールバーの図形は記号で出す。
// markup は中心を原点にした図形で、ブラウザのページにも渡す。
// {w} {h} は幅と高さ、{l} {t} {r} {b} は左・上・右・下の端の座標に置き換える
const TOOLS: { shape: IllustrationShape; icon: string; name: string; markup: string }[] = [
  { shape: 'circle', icon: '○', name: '丸', markup: '<ellipse rx="{r}" ry="{b}"/>' },
  { shape: 'square', icon: '□', name: '四角', markup: '<rect x="{l}" y="{t}" width="{w}" height="{h}" rx="14"/>' },
  { shape: 'triangle', icon: '△', name: '三角', markup: '<path d="M0 {t}L{r} {b}H{l}Z"/>' },
]
const toolOf = (shape: IllustrationShape) => TOOLS.find(t => t.shape === shape)

const markupOf = ({ shape, w, h }: IllustrationItem) => {
  const values: Record<string, number> = { w, h, l: -w / 2, t: -h / 2, r: w / 2, b: h / 2 }

  return (toolOf(shape)?.markup ?? '').replace(/\{(\w)\}/g, (_, key: string) => String(values[key]))
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const round = (value: number) => Math.round(value * 100) / 100

// 大きさ・角度・位置を整え、回転した図形を囲む範囲がキャンバスに収まるようにする（canvas/index.html にも同じ計算がある）
const fit = (item: IllustrationItem): IllustrationItem => {
  const w = round(clamp(item.w, MIN_SIZE, WIDTH - EDGE * 2))
  const h = round(clamp(item.h, MIN_SIZE, WIDTH - EDGE * 2))
  const angle = round(((item.angle % 360) + 360) % 360)
  const cos = Math.abs(Math.cos((angle * Math.PI) / 180))
  const sin = Math.abs(Math.sin((angle * Math.PI) / 180))
  // 収まりきらない大きさなら中央に置く
  const center = (value: number, size: number, max: number) =>
    round(size > max - EDGE * 2 ? max / 2 : clamp(value, EDGE + size / 2, max - EDGE - size / 2))

  return {
    ...item,
    x: center(item.x, w * cos + h * sin, WIDTH),
    y: center(item.y, w * sin + h * cos, HEIGHT),
    w,
    h,
    angle,
  }
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

// ページから届いた操作を一覧に当てはめる。形の合わないものは無視する
const applyOp = (now: readonly IllustrationItem[], op: unknown): IllustrationItem[] => {
  const { type, id, shape, x, y, w, h, angle } = (op ?? {}) as Record<string, unknown>
  if (!isNumber(x) || !isNumber(y) || !isNumber(w) || !isNumber(h)) {
    return [...now]
  }
  const tool = TOOLS.find(t => t.shape === shape)
  if (type === 'add' && tool) {
    return [...now, fit({ id: Math.max(0, ...now.map(item => item.id)) + 1, shape: tool.shape, x, y, w, h, angle: 0 })]
  }

  return now.map(item =>
    type === 'update' && item.id === id && isNumber(angle) ? fit({ ...item, x, y, w, h, angle }) : item,
  )
}

const canvasSvg = (placed: readonly IllustrationItem[]) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">` +
  `<rect x="1" y="1" width="${WIDTH - 2}" height="${HEIGHT - 2}" fill="#ffffff" stroke="#757575" stroke-width="2"/>` +
  `<g fill="#eeeeee" stroke="#595959" stroke-width="2">` +
  placed.map(item => `<g transform="translate(${item.x} ${item.y}) rotate(${item.angle})">${markupOf(item)}</g>`).join('') +
  '</g></svg>'

const describe = (placed: readonly IllustrationItem[]) =>
  placed.length === 0 ? '空のキャンバス' : `キャンバス: ${placed.map(item => toolOf(item.shape)?.name ?? '').join('、')}`

// ページを配っている子プロセス。プラグインの再読み込みやセッションの終了で、エンジンが止める
let server: Child | null = null

const sendCanvas = async ($: EngineInterface) => {
  if (!server) {
    return
  }
  const canvas = {
    width: WIDTH,
    height: HEIGHT,
    edge: EDGE,
    minSize: MIN_SIZE,
    tools: TOOLS.map(({ shape, name, markup }) => ({ shape, name, markup })),
    items: await read($, items),
    shownAt: (await read($, shown)).at,
  }
  await $.process.send({ token: server, text: `${JSON.stringify({ canvas })}\n` })
}

const change = async ($: EngineInterface, fn: (now: readonly IllustrationItem[]) => IllustrationItem[]) => {
  await update($, items, fn)
  await sendCanvas($)
}

// 今の図形を、パネルのキャンバスに反映する
async function showLatest($: EngineInterface) {
  const latest = await read($, items)
  const at = await $.clock.now()
  await update($, shown, () => ({ items: latest, at }))
  // ページにも反映した時刻を出す
  await sendCanvas($)
}

// 時間ごとの反映。変わっていなければ書かない（描き直しも起きない）
export async function publishCanvas($: EngineInterface) {
  if (JSON.stringify(await read($, items)) !== JSON.stringify((await read($, shown)).items)) {
    await showLatest($)
  }
}

const timeOf = (ms: number) => {
  const at = new Date(ms)

  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
}

// 子プロセスが終わるまで、ページの操作を受け取り続ける
const listen = async ($: EngineInterface, token: Child) => {
  let rest = ''
  let errors = ''
  try {
    for (;;) {
      const piece = await $.process.read({ token })
      if ('exit' in piece) {
        break
      }
      if (!('text' in piece)) {
        continue
      }
      if (piece.stream === 'stderr') {
        errors = (errors + piece.text).slice(-2000)
        continue
      }
      const lines = (rest + piece.text).split('\n')
      rest = lines.pop() ?? ''
      for (const line of lines) {
        const message = JSON.parse(line) as { url?: string; op?: unknown }
        if (message.url) {
          const text = message.url
          await update($, editor, () => ({ status: 'open' as const, text }))
        } else if ((message.op as { type?: unknown } | null | undefined)?.type === 'publish') {
          await showLatest($)
        } else {
          await change($, now => applyOp(now, message.op))
        }
      }
    }
  } catch (error) {
    errors ||= String(error)
  }
  if (server === token) {
    server = null
  }
  const reason = errors.trim().split('\n').at(-1) ?? ''
  await update($, editor, () => (reason ? { status: 'error' as const, text: reason } : CLOSED))
}

// ページを開く。shape があれば、その図形を選んだ状態で始まる
const openEditor = async ($: EngineInterface, shape?: IllustrationShape) => {
  try {
    if (!server) {
      const { token } = await $.process.open({ argv: ['python3', `${$.plugin.root}/canvas/server.py`] })
      server = token
      void listen($, token)
      await sendCanvas($)
    }
    await $.process.send({ token: server, text: `${JSON.stringify({ open: true, shape })}\n` })
  } catch (error) {
    await update($, editor, () => ({ status: 'error' as const, text: String(error) }))
  }
}

// 再読み込みの前の続きから始める
export async function resumeIllustration($: EngineInterface) {
  // 開いていたページは、子プロセスごと止まっている
  await update($, editor, () => CLOSED)
  // 以前の版で載せた図形には、大きさや角度が無い
  const complete = (now: readonly IllustrationItem[]) =>
    now.map(item => ({ ...item, w: item.w ?? OLD_SIZE, h: item.h ?? OLD_SIZE, angle: item.angle ?? 0 }))
  await update($, items, complete)
  await update($, shown, now => ({ ...now, items: complete(now.items) }))
}

export const registerIllustration = (on: Parameters<Register>[0]) => {
  // 起動時の登録は register.tsx の session.start が行う（同じイベントは 1 回しか登録できない）
  on('command.run', { command: 'illustration' }, async $ => {
    await $.ui.open({ id: ILLUSTRATION_PANE, title: ILLUSTRATION_TITLE })

    return { text: 'イラスト作成を開きました。' }
  })

  on('ui.render', { component: 'Pane', requestId: ILLUSTRATION_PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Button, Text } = table
    const Svg = 'Svg' in table ? table.Svg : undefined
    const { items: placed, at } = await read($, shown)
    const page = await read($, editor)

    return (
      <Box flexDirection="column" gap="sm">
        {/* ヘッダーのタブは VS Code 側が右半分に置き、幅が狭いと隠れる。位置を変えられないので、本文の左上にも並べる */}
        <Box key="pane-tabs" flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={1} flexShrink={0}>
          {await $.ui.render({ plugin: 'worktree-overview', component: 'paneTabs', props: { current: ILLUSTRATION_PANE } })}
        </Box>
        <Box gap="sm">
          {TOOLS.map(tool => (
            <Button key={tool.shape} onPress={() => openEditor($, tool.shape)}>
              {tool.icon}
            </Button>
          ))}
          <Button key="browser" variant="primary" onPress={() => openEditor($)}>
            ブラウザで配置する
          </Button>
        </Box>
        <Text dimColor>
          図形を押すと、その図形を描ける状態でブラウザが開きます。描いた内容は、ページの「表示を更新」か 5 分ごとに反映します{at > 0 ? `（最終反映 ${timeOf(at)}）` : ''}
        </Text>
        {page.status === 'open' && <Text dimColor>ブラウザで編集中: {page.text}</Text>}
        {page.status === 'error' && <Text color="error">ブラウザのページを開けませんでした: {page.text}</Text>}
        {e.surface !== 'terminal' && Svg ? (
          <Svg source={canvasSvg(placed)} alt={describe(placed)} />
        ) : (
          <Text>{describe(placed)}</Text>
        )}
      </Box>
    )
  })
}

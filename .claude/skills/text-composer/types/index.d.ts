// ボタン 1 つ分の設定。label はボタンの名前、text は転送する文
export type Phrase = { id: string; label: string; text: string }

// 【注意事項】などの見出しと、その下に並ぶボタン
export type Group = { id: string; label: string; phrases: Phrase[] }

export type Mode = 'compose' | 'edit'

// 【編集】で開いている項目。rev は開くたびに増やし、入力欄を保存済みの文で作り直す
export type Editing = { id: string; rev: number }

// 「+」で開く追加ウインドウ。groupId は追加先の見出しで、閉じている間は null。
// rev は開くたびに増やし、入力欄を空で作り直す
export type Adding = { groupId: string | null; rev: number; error: string | null }

// 項目 1 つへの変更。before が null なら追加、after が null なら削除、両方あれば更新。
// index は見出しの中での位置で、消えた項目を元の場所に戻すのに使う
export type Change = { groupId: string; index: number; before: Phrase | null; after: Phrase | null }

// 新しいものほど後ろに置く
export type History = { undo: Change[]; redo: Change[] }

export type Notice = { text: string; isError: boolean }

declare module 'claude-code' {
  interface PluginState {
    'text-composer': {
      groups: Shaped<Group[]>
      mode: Mode
      editing: Shaped<Editing | null>
      adding: Shaped<Adding>
      // 削除モードの間は true。各ボタンに「×」を出す
      deleting: boolean
      // このセッションで行った変更だけを持つ
      history: Shaped<History>
      // 【作成】で選んだ項目の id
      picked: string[]
      notice: Shaped<Notice | null>
    }
  }
}

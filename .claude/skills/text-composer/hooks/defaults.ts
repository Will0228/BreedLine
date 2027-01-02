import type { Group, Phrase } from '../types'

const blank = (id: string, label: string): Phrase => ({ id, label, text: '' })

// まだ何も保存していないときに並べるボタン
export const DEFAULT_GROUPS: Group[] = [
  {
    id: 'cautions',
    label: '注意事項',
    phrases: [
      blank('performance', 'パフォーマンス'),
      blank('bug', 'バグ'),
      {
        id: 'disconnect',
        label: 'サーバー接続切れ',
        text: `* 進行不能になるケースが存在する場合には対応を進めずに一度自分に対して相談を行なってください
　* なお、その場合は以下のことを実装箇所ごとに簡潔にまとめてください（最大3行）
　　* 何が原因で問題が起きるのか、その場合にどのようになるのか
　　* Claudeが推奨する対応方針（最大3つまで提案可能。）`,
      },
      blank('design', '設計'),
      blank('reliability', '信頼性'),
      blank('policy', '実装方針'),
      blank('asset-settings', 'アセットの設定漏れ'),
    ],
  },
  {
    id: 'tests',
    label: 'テスト',
    phrases: Array.from({ length: 8 }, (_, i) => blank(`test${i + 1}`, `Test${i + 1}`)),
  },
]

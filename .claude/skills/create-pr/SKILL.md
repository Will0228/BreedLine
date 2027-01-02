---
name: create-pr
description: 現在のブランチの変更差分からタイトル（【feat】などの接頭語付き）と本文（概要・詳細）を作り、GitHub の Pull Request を作成する。「PRを作って」「プルリクを出して」「PR作成」などと頼まれたときに使う。
argument-hint: "[マージ先ブランチ（省略時はリポジトリの既定ブランチ）]"
---

# PR を作成する

マージ先の指定: $ARGUMENTS（空なら既定ブランチ）

## 1. 状態と差分を確認する

最初に `gh auth status` を実行する。`gh` が無い、または未ログインなら、push せずに止まり、`gh` の導入と `gh auth login` を案内する。ブラウザの自動操作で代わりに作成しない。

```bash
git status -sb
git fetch origin
gh pr list --head <branch> --state open --json url   # すでに開いている PR の確認
git symbolic-ref --short refs/remotes/origin/HEAD   # 既定ブランチ（例: origin/main）
git log --oneline origin/<base>..HEAD
git diff --stat origin/<base>...HEAD
git diff origin/<base>...HEAD
```

- 差分が大きいときは `--stat` で全体を把握し、主要なファイルを個別に読む。`.unity` / `.prefab` / `.asset` / `.meta` / lock ファイルなどの自動生成差分は、要点だけ確認すればよい。
- コミットメッセージだけで判断せず、必ず実際の差分を根拠にする。

次の場合は PR を作らず、状況を伝えて止まる。

- 現在のブランチがマージ先と同じ、またはマージ先に対するコミットがない
- 同じブランチの PR がすでに開いている（URL を伝える。更新は頼まれたときだけ行う）

未コミットの変更は PR に含まれない。勝手にコミットせず、含まれていないことを最後の報告で伝える。

## 2. タイトルを決める

形式: `【接頭語】変更内容の要約`

| 接頭語 | 使う場面 |
| --- | --- |
| `feat` | 新規実装。これまでなかった機能の追加 |
| `fix` | 改修。既存機能の仕様や挙動の変更・改善（バグ修正には使わない） |
| `bugfix` | バグ修正。意図どおりに動いていなかったものを直す |
| `refactor` | 挙動を変えないコードの整理 |
| `perf` | 処理速度・メモリなどの性能改善 |
| `asset` | 画像・音声・Prefab・シーンなどのアセットの追加・更新が主な変更 |
| `docs` | ドキュメントのみの変更 |
| `test` | テストのみの追加・修正 |
| `chore` | 雑用。設定、パッケージ更新、開発ツールなど、上のどれにも当たらないもの |

- 接頭語は 1 つだけ。複数の種類が混ざるときは、PR の主目的に当たるものを選ぶ。
- 要約は日本語で 30 文字程度まで。何がどう変わるかを書き、末尾に句点を付けない。
- 例: `【feat】配合画面に親の能力比較を追加` / `【bugfix】セーブ後に所持金が戻る問題を修正`

## 3. 本文を書く

見出しは次の 2 つだけにし、`#` を付けた大タイトルとして書く。

```markdown
# 概要
この PR で何をするのか、なぜ必要なのかを 1〜3 文で書く。

# 詳細
- 主な変更点を箇条書きで書く
- 1 項目 1 変更、目安は 3〜7 項目
```

- レビューする人に向けて簡潔に書く。ファイル名の羅列ではなく、変更の内容と影響を書く。
- 差分から読み取れない理由や、実施していない動作確認を書かない。
- 署名行を付ける指示が別にある場合は、本文の末尾に付ける。

## 4. 公開する前に確認する

push した時点で内容は GitHub に残り、後から消しても履歴や他の人の手元に残りうる。push の前に次の 2 つを行う。

**秘密情報の確認**: PR に含まれる全コミットの追加行とファイル名を調べる。途中のコミットで消した内容も push されるため、最終的な差分だけで判断しない。次のコマンドは、値を表示せずに該当箇所だけを出す。

```bash
git log -p --no-color --format='commit %h' origin/<base>..HEAD | python3 -c '
import re, sys
rules = {
    "秘密鍵": r"-----BEGIN [A-Z ]*PRIVATE KEY",
    "トークン": r"gh[pousr]_\w{20,}|github_pat_\w{20,}|sk-[\w-]{20,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}",
    "パスワードなどの代入": r"(?i)(password|passwd|secret|api_?key|access_?token)\w*[\"\x27]?\s*[:=]\s*[\"\x27][^\"\x27\s]{8,}",
}
commit = path = ""
for line in sys.stdin.buffer.read().decode("utf-8", "replace").split("\n"):
    if line.startswith("commit "): commit = line[7:]
    elif line.startswith("+++ "):
        path = line[6:]
        if re.search(r"(^|/)\.env|\.(pem|p12|pfx|key|keystore|jks|mobileprovision)$|credentials", path): print(commit, path, "ファイル名")
    elif line.startswith("+"):
        for name, rule in rules.items():
            if re.search(rule, line): print(commit, path, name)
'
```

- 該当があれば中身を見て判断する。本物の可能性があれば push せずに止まり、場所だけを伝える（値は書かない）。
- 何も出なくても、安全が保証されるわけではない。個人情報や社外秘の内容が無いかは、差分を読んで判断する。

**ユーザーの確認**: 次を見せて、push と PR の作成をしてよいか尋ね、返事を待つ。

- マージ先とブランチ、リポジトリの公開範囲（`gh repo view --json visibility`）
- タイトルと本文
- 含まれるコミットと変更ファイル
- 秘密情報の確認結果

## 5. push して PR を作成する

承認された内容のまま実行する。確認後にコミットや文面が変わったら、もう一度確認する。本文は一時ディレクトリのファイルに書き出してから渡す（引用符や改行の崩れを防ぐため）。

```bash
git push -u origin HEAD
gh pr create --base <base> --head <branch> --title '<タイトル>' --body-file <本文ファイル>
```

- `<base>` は `origin/` を除いた名前にする。
- force push はしない。push が拒否されたら、理由を伝えて止まる。
- マージはしない。

## 6. 報告する

PR の URL（作成できなかった場合はその理由と、必要な操作）、タイトル、未コミットのまま残っている変更があればその旨を短く伝える。

#!/usr/bin/env python3
"""GitHub の PR 作成画面を Google Chrome で開き、「Create pull request」を押して PR の URL を出す（macOS 用）。

使い方: create_pr_in_chrome.py <owner>/<repo> <base> <branch> <タイトル> <本文ファイル>

終了コード:
  0 作成した（最後の行が PR の URL）
  2 同じブランチの PR がすでに開いている（最後の行がその URL）
  3 押していない（作成画面は開いたまま）
  4 押したが、作成されたことを確認できない
"""
import json
import re
import subprocess
import sys
import time
from urllib.parse import quote, urlencode

OPEN_TAB = '''on run argv
tell application "Google Chrome"
activate
if (count of windows) = 0 then make new window
set t to make new tab at end of tabs of front window with properties {URL:item 1 of argv}
return id of t as text
end tell
end run'''

RUN_JS = '''on run argv
tell application "Google Chrome"
repeat with w in windows
repeat with t in tabs of w
if (id of t as text) is item 1 of argv then return execute t javascript (item 2 of argv)
end repeat
end repeat
end tell
error "tab closed"
end run'''

# 開いた画面の状態を調べ、press が true のときだけ作成ボタンを 1 回押す。
# 送信先と内容が指定どおりのフォームでなければ押さない
PAGE_JS = r'''(() => {
  const want = __WANT__;
  const say = (state, url) => JSON.stringify({ state, url: url || location.href });
  const flat = s => (s || '').replace(/\r\n/g, '\n').trim();
  if (location.origin !== want.origin) return say('elsewhere');
  const prPath = new RegExp('^/' + want.repo.replace(/[.]/g, '\\.') + '/pull/\\d+/?$', 'i');
  if (prPath.test(location.pathname)) return say('created');
  if (/^\/(login|session)/.test(location.pathname)) return say('login');
  if (document.readyState !== 'complete') return say('loading');
  const open = [...document.querySelectorAll('a[href]')].find(a =>
    /^view pull request$/i.test(a.textContent.trim()) && prPath.test(new URL(a.href).pathname));
  if (open) return say('exists', open.href);
  if (!location.pathname.toLowerCase().startsWith('/' + want.repo.toLowerCase() + '/compare/')) return say('elsewhere');
  const title = document.querySelector('input[name="pull_request[title]"]');
  const body = document.querySelector('textarea[name="pull_request[body]"]');
  const form = title && title.form;
  if (!form && /isn.t anything to compare/i.test(document.body.innerText)) return say('nothing');
  if (!form || !body || body.form !== form) return say('noform');
  if (flat(title.value) !== flat(want.title) || flat(body.value) !== flat(want.body)) return say('mismatch');
  const button = [...form.querySelectorAll('button')].find(b =>
    b.type === 'submit' && /^create pull request$/i.test(b.textContent.trim()));
  if (!button) return say('nobutton');
  if (button.disabled) return say('disabled');
  if (want.press) button.click();
  return say(want.press ? 'pressed' : 'ready');
})()'''

WHY = {
    'login': 'Chrome で GitHub にログインしていません',
    'elsewhere': 'PR の作成画面が表示されませんでした（権限や URL を確認してください）',
    'nothing': 'マージ先との差分がありません（すでにマージ済みの可能性があります）',
    'noform': '作成画面の入力欄が見つかりません（GitHub の画面が変わった可能性があります）',
    'mismatch': '画面のタイトルか本文が、指定した内容と一致しません',
    'nobutton': '「Create pull request」ボタンが見つかりません',
    'disabled': '「Create pull request」ボタンが押せない状態です',
    'loading': '画面の読み込みが終わりませんでした',
}
TURN_ON = ('Chrome の設定で、外部からのボタン操作がオフになっています。メニューバーの '
           '[表示] > [デベロッパー] > [Apple Events からの JavaScript を許可] をオンにしてください')


def osascript(script, *args):
    done = subprocess.run(['osascript', '-', *args], input=script, capture_output=True, text=True, timeout=90)
    if done.returncode != 0:
        raise RuntimeError(done.stderr.strip())
    return done.stdout.strip()


def stop(code, *lines):
    print(*lines, sep='\n')
    sys.exit(code)


def main():
    repo, base, branch, title, path = sys.argv[1:]
    with open(path, encoding='utf-8') as f:
        body = f.read()
    query = urlencode({'expand': 1, 'title': title, 'body': body}, quote_via=quote)
    url = f'https://github.com/{repo}/compare/{quote(base)}...{quote(branch)}?{query}'

    def look(press=False):
        want = {'origin': 'https://github.com', 'repo': repo, 'title': title, 'body': body, 'press': press}
        return json.loads(osascript(RUN_JS, tab, PAGE_JS.replace('__WANT__', json.dumps(want))))

    try:
        tab = osascript(OPEN_TAB, url)
    except (RuntimeError, subprocess.TimeoutExpired) as e:
        stop(3, f'Chrome を操作できませんでした: {e}', url)

    page = {'state': 'loading'}
    try:
        for _ in range(30):
            time.sleep(1)
            page = look()
            if page['state'] in ('ready', 'exists', 'login', 'nothing'):
                break
    except (RuntimeError, subprocess.TimeoutExpired, ValueError) as e:
        is_off = re.search(r'\(12\)|JavaScript', str(e))
        stop(3, TURN_ON if is_off else f'画面を確認できませんでした: {e}', url)
    if page['state'] == 'exists':
        stop(2, '同じブランチの PR がすでに開いています', page['url'])
    if page['state'] != 'ready':
        stop(3, WHY.get(page['state'], page['state']), url)

    # 二重に作らないよう、押すのは 1 回だけ
    try:
        page = look(press=True)
    except (RuntimeError, subprocess.TimeoutExpired, ValueError) as e:
        stop(4, f'ボタンを押した結果を確認できませんでした: {e}', url)
    if page['state'] != 'pressed':
        stop(3, WHY.get(page['state'], page['state']), url)
    for _ in range(30):
        time.sleep(1)
        try:
            page = look()
        except (RuntimeError, subprocess.TimeoutExpired, ValueError):
            continue  # 画面の切り替わり中
        if page['state'] == 'created':
            stop(0, '作成しました', page['url'].split('?')[0].split('#')[0])
    stop(4, 'ボタンは押しましたが、PR の画面に切り替わりませんでした', url)


if __name__ == '__main__':
    main()

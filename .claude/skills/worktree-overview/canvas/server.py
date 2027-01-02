"""イラスト作成の、ブラウザ側のページを配るサーバー。

図形の正しい一覧はプラグイン（hooks/illustration.tsx）が持ち、ここは中継だけをする。
- 標準入力: プラグインから 1 行 1 件の JSON。{"canvas": ...} は全ページへ配り、{"open": true} はブラウザを開く
  （"shape" があれば URL の # に付け、ページがその図形を選んだ状態で始まる）
- 標準出力: プラグインへ 1 行 1 件の JSON。最初に {"url": ...}、その後はページでの操作 {"op": ...}
標準入力が閉じたら（プラグインの再読み込みやセッションの終了）、一緒に終わる。
"""

import http.server
import json
import os
import queue
import secrets
import sys
import threading
import webbrowser

MAX_BODY = 10_000
KEEP_ALIVE_SECONDS = 15
PAGE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "index.html")

# 同じ PC の他のページやプログラムから触られないように、推測できない文字列を URL に入れる
base = f"/{secrets.token_urlsafe(24)}/"
lock = threading.Lock()
pages = set()
canvas = "null"


def tell_plugin(message):
    with lock:
        print(json.dumps(message), flush=True)


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == base:
            with open(PAGE, "rb") as file:
                body = file.read()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        elif self.path == base + "events":
            self.stream()
        else:
            self.send_error(404)

    def stream(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        mine = queue.Queue()
        with lock:
            pages.add(mine)
            mine.put(canvas)
        try:
            while True:
                try:
                    text = f"data: {mine.get(timeout=KEEP_ALIVE_SECONDS)}\n\n"
                except queue.Empty:
                    text = ": keep-alive\n\n"
                self.wfile.write(text.encode())
                self.wfile.flush()
        except OSError:
            pass  # ページが閉じられた
        finally:
            with lock:
                pages.discard(mine)

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        if self.path != base + "op" or not 0 < length <= MAX_BODY:
            self.send_error(404)
            return
        try:
            message = json.loads(self.rfile.read(length))
        except ValueError:
            self.send_error(400)
            return
        tell_plugin({"op": message})
        self.send_response(204)
        self.end_headers()


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True


sys.stdin.reconfigure(encoding="utf-8")
server = Server(("127.0.0.1", 0), Handler)
url = f"http://127.0.0.1:{server.server_port}{base}"
threading.Thread(target=server.serve_forever, daemon=True).start()
tell_plugin({"url": url})

for line in sys.stdin:
    command = json.loads(line)
    if "canvas" in command:
        with lock:
            canvas = json.dumps(command["canvas"])
            for page in pages:
                page.put(canvas)
    if command.get("open"):
        shape = command.get("shape")
        webbrowser.open(f"{url}#{shape}" if shape else url)

# -*- coding: utf-8 -*-
"""电脑端本地预览服务：静态托管 site/，并把 /em/* 代理到天天基金接口（手机 UA）。

为什么需要：2026-12-27 实测，fundmobapi.eastmoney.com 对桌面 Chrome/Edge 的 UA 返回
{"Datas":null,"ErrCode":61136403}；手机 UA、Firefox/Safari 正常。电脑上运行本脚本后
用 http://127.0.0.1:8765/ 打开页面，页面会自动走 /em 代理。

用法：python tools/serve.py [--port 8765] [--no-open]
依赖：仅 Python 3 标准库。
"""
import argparse
import http.server
import json
import os
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
import webbrowser

ROOT = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.realpath(os.path.join(ROOT, "..", "site"))
UPSTREAM = "https://fundmobapi.eastmoney.com"
MOBILE_UA = ("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
             "(KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36")

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
}


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = "nzlocal/1.0"

    def log_message(self, fmt, *args):
        # 静默常规访问日志，避免窗口被刷屏
        pass

    def _send(self, code, body, ctype, extra=None):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _proxy_em(self, path, query):
        rest = path[len("/em/"):]
        if not rest.startswith("FundMNewApi/") or ".." in rest:
            return self._send(404, '{"Success":false,"ErrMsg":"bad proxy path"}', "application/json; charset=utf-8")
        url = UPSTREAM + "/" + rest + ("?" + query if query else "")
        req = urllib.request.Request(url, headers={
            "User-Agent": MOBILE_UA,
            "Accept": "application/json, text/plain, */*",
            "Connection": "close",
        })
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                body = r.read()
                ctype = r.headers.get("Content-Type", "application/json; charset=utf-8")
            return self._send(200, body, ctype)
        except urllib.error.HTTPError as e:
            body = e.read() or b"{}"
            return self._send(e.code, body, "application/json; charset=utf-8")
        except Exception as e:  # noqa: BLE001
            msg = json.dumps({"Success": False, "ErrMsg": "proxy error: %s" % e}, ensure_ascii=False)
            return self._send(502, msg, "application/json; charset=utf-8")

    def _static(self, path):
        rel = urllib.parse.unquote(path.lstrip("/")) or "index.html"
        target = os.path.realpath(os.path.join(SITE, rel))
        if target != SITE and not target.startswith(SITE + os.sep):
            return self._send(403, "forbidden", "text/plain; charset=utf-8")
        if os.path.isdir(target):
            target = os.path.join(target, "index.html")
        if not os.path.isfile(target):
            return self._send(404, "not found", "text/plain; charset=utf-8")
        with open(target, "rb") as f:
            body = f.read()
        ext = os.path.splitext(target)[1].lower()
        self._send(200, body, MIME.get(ext, "application/octet-stream"))

    def do_GET(self):
        u = urllib.parse.urlsplit(self.path)
        if u.path.startswith("/em/"):
            return self._proxy_em(u.path, u.query)
        return self._static(u.path)

    def do_HEAD(self):
        return self.do_GET()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--no-open", action="store_true")
    args = ap.parse_args()
    if not os.path.isfile(os.path.join(SITE, "index.html")):
        print("[错误] 找不到 %s" % os.path.join(SITE, "index.html"), file=sys.stderr)
        return 1
    httpd = None
    port = args.port
    for p in range(args.port, args.port + 11):
        try:
            httpd = http.server.ThreadingHTTPServer((args.host, p), Handler)
            port = p
            break
        except OSError:
            continue
    if httpd is None:
        print("[错误] 端口 %d-%d 都被占用" % (args.port, args.port + 10), file=sys.stderr)
        return 1
    url = "http://%s:%d/" % (args.host, port)
    print("[本地预览] %s" % url)
    print("  静态目录 %s" % SITE)
    print("  /em/* 代理 %s（手机 UA）" % UPSTREAM)
    print("  关闭本窗口或按 Ctrl+C 停止服务")
    sys.stdout.flush()
    if not args.no_open:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())

import ipaddress
import json
import os
import re
import socket
import sqlite3
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

db = sqlite3.connect("tower.db", check_same_thread=False)
lock = threading.Lock()
db.executescript("""
CREATE TABLE IF NOT EXISTS apps(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, url TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS checks(app INTEGER, at INTEGER, status TEXT, ms INTEGER, detail TEXT);
""")
wake = threading.Event()


def endpoint(url):
    u = urlsplit(url)
    if (not re.fullmatch(r'https://[a-zA-Z0-9.-]+(?:/[^\s?#\\]*)?', url)
            or not u.hostname or '.' not in u.hostname or len(url) > 500):
        raise ValueError("Enter a public https:// address without credentials, query or port.")
    return u.hostname


def probe(url):
    try:
        host = endpoint(url)
        if host in os.environ.get("TOWER_PROXY_HOSTS", "").split(",") and (
            os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
        ):
            route = ["--noproxy", ""]
        else:
            ip = ipaddress.ip_address(socket.gethostbyname(host))
            if not ip.is_global or ip.is_multicast:
                return "Blocked", None, "Non-public address"
            route = ["--noproxy", "*", "--resolve", f"{host}:443:{ip}"]
        result = subprocess.run([
            'curl', '-q', '-g', *route,
            '--max-time', '10', '--max-filesize', '1048576', '-so', '/dev/null',
            '-w', '%{http_code} %{time_starttransfer}', '--', url
        ], capture_output=True, text=True, timeout=12)
        if result.returncode not in (0, 63):
            return "Failed", None, {28:"Timeout after 10 seconds", 60:"Certificate verification failed",
                                    35:"TLS handshake failed", 7:"Connection failed"}.get(
                                        result.returncode, f"Network error {result.returncode}")
        code, seconds = result.stdout.split()
        ms = round(float(seconds)*1000)
        state = ("Slow" if ms > 1500 else "Healthy") if code.startswith('2') else "Failed"
        return state, ms, "HTTP " + code
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return "Failed", None, "DNS or connection error"


def check(row):
    uid, url = row
    data = probe(url)
    with lock, db:
        if db.execute("SELECT 1 FROM apps WHERE id=?", (uid,)).fetchone():
            db.execute("INSERT INTO checks VALUES(?,?,?,?,?)", (uid, int(time.time()), *data))
            db.execute("""DELETE FROM checks WHERE app=? AND rowid NOT IN
                (SELECT rowid FROM checks WHERE app=? ORDER BY rowid DESC LIMIT 60)""", (uid, uid))


def monitor():
    with ThreadPoolExecutor(6) as pool:
        while True:
            wake.clear()
            with lock:
                rows = db.execute("""SELECT id,url FROM apps WHERE NOT EXISTS
                    (SELECT 1 FROM checks WHERE app=id AND at>?)""", (time.time()-60,)).fetchall()
            list(pool.map(check, rows))
            wake.wait(2)


class Handler(BaseHTTPRequestHandler):
    def respond(self, data, code=200, mime="application/json"):
        body = data if isinstance(data, bytes) else json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/":
            return self.respond(Path("index.html").read_bytes(), mime="text/html; charset=utf-8")
        if self.path != "/apps":
            return self.respond({}, 404)
        with lock:
            apps = [dict(id=i, name=n, url=u, history=db.execute(
                "SELECT at,status,ms,detail FROM checks WHERE app=? ORDER BY rowid", (i,)).fetchall())
                for i,n,u in db.execute("SELECT * FROM apps")]
        self.respond(apps)

    def do_POST(self):
        if self.path != "/apps" or self.headers.get("X-Tower") != "1":
            return self.respond({}, 403)
        try:
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size < 4096:
                raise ValueError("Invalid request")
            data = json.loads(self.rfile.read(size))
            with lock, db:
                if "remove" in data:
                    db.execute("DELETE FROM apps WHERE id=?", (data["remove"],))
                    db.execute("DELETE FROM checks WHERE app=?", (data["remove"],))
                else:
                    name, url = data["name"].strip(), data["url"].strip()
                    endpoint(url)
                    if not 1 <= len(name) <= 50 or db.execute("SELECT count(*) FROM apps").fetchone()[0]>=30:
                        raise ValueError("Enter a name. Maximum 30 apps.")
                    db.execute("INSERT INTO apps(name,url) VALUES(?,?)", (name,url))
            wake.set()
            self.respond({})
        except sqlite3.IntegrityError:
            self.respond("Already connected", 409)
        except (ValueError, KeyError, TypeError, AttributeError) as error:
            self.respond(str(error), 400)


if __name__ == "__main__":
    threading.Thread(target=monitor, daemon=True).start()
    ThreadingHTTPServer(("127.0.0.1", 8000), Handler).serve_forever()

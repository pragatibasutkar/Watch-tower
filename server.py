import integrations as providers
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
CREATE TABLE IF NOT EXISTS events(app INTEGER, at INTEGER, kind TEXT, line INTEGER);
CREATE TABLE IF NOT EXISTS regions(app INTEGER PRIMARY KEY, city TEXT);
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
    alert = None
    with lock, db:
        if db.execute("SELECT 1 FROM apps WHERE id=?", (uid,)).fetchone():
            previous = db.execute("SELECT status FROM checks WHERE app=? ORDER BY rowid DESC LIMIT 1",(uid,)).fetchone()
            if os.getenv("WA_TOKEN") and (previous or ("Healthy",))[0] != data[0]:
                alert = db.execute("SELECT name FROM apps WHERE id=?", (uid,)).fetchone()[0]
            db.execute("INSERT INTO checks VALUES(?,?,?,?,?)", (uid, int(time.time()), *data))
            db.execute("""DELETE FROM checks WHERE app=? AND rowid NOT IN
                (SELECT rowid FROM checks WHERE app=? ORDER BY rowid DESC LIMIT 60)""", (uid, uid))


    if alert:
        providers.notify(alert, data[0])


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
        if self.path == "/supabase-config.js?v=1":
            self.path = "/supabase-config.js"
        if self.path in ("/accounts.js?v=sb1","/accounts.js?v=sb2","/accounts.js?v=email1"):
            self.path = "/accounts.js"
        if self.path == "/monitor.js?v=3":
            self.path = "/monitor.js"
        if self.path in ("/supabase-config.js","/accounts.js","/monitor.js","/monitor.css","/manifest.webmanifest","/tower-192.png","/tower-512.png"):
            mime = {"js":"text/javascript","css":"text/css","png":"image/png","webmanifest":"application/manifest+json"}
            return self.respond(Path(self.path[1:]).read_bytes(), mime=mime[self.path.split(".")[-1]])
        if self.path in ("/extra.js?v=browser1","/extra.js?v=2","/extra.js?v=3"):
            self.path = "/extra.js"
        if self.path in ("/sdk.js","/extra.js","/land.js","/extra.css","/status.html"):
            mime = "text/javascript" if self.path.endswith(".js") else "text/css" if self.path.endswith(".css") else "text/html"
            return self.respond(Path(self.path[1:]).read_bytes(), mime=mime+"; charset=utf-8")
        if self.path == "/status.json":
            with lock:
                rows = db.execute("""SELECT name,status,at FROM apps JOIN checks ON app=id
                    WHERE checks.rowid=(SELECT max(c.rowid) FROM checks c WHERE c.app=apps.id)""").fetchall()
            return self.respond(rows)
        if self.path == "/":
            return self.respond(Path("index.html").read_bytes(), mime="text/html; charset=utf-8")
        if self.path != "/apps":
            return self.respond({}, 404)
        with lock:
            apps = [dict(id=i, name=n, url=u, publicOrigin=os.getenv("PUBLIC_ORIGIN","").rstrip("/"),
                city=(db.execute("SELECT city FROM regions WHERE app=?",(i,)).fetchone() or [""])[0],
                errors=db.execute("SELECT at,kind,line FROM events WHERE app=? ORDER BY rowid DESC LIMIT 20",(i,)).fetchall(),
                history=db.execute(
                "SELECT at,status,ms,detail FROM checks WHERE app=? ORDER BY rowid", (i,)).fetchall())
                for i,n,u in db.execute("SELECT * FROM apps")]
        self.respond(apps)

    def do_POST(self):
        event = re.fullmatch(r"/events/([0-9]{1,12})",self.path)
        if not event and (self.path not in ("/apps","/assist") or self.headers.get("X-Tower") != "1"):
            return self.respond({}, 403)
        try:
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size < 4096:
                raise ValueError("Invalid request")
            data = json.loads(self.rfile.read(size))
            if event:
                uid = int(event[1])
                kind, line = data["kind"], int(data["line"])
                if kind not in ("Error","TypeError","RangeError","ReferenceError","SyntaxError","Unhandled rejection") or not 0<=line<=10000000:
                    raise ValueError("Invalid event")
                with lock, db:
                    app = db.execute("SELECT url FROM apps WHERE id=?", (uid,)).fetchone()
                    if not app or self.headers.get("Origin") != "https://"+endpoint(app[0]):
                        return self.respond({},403)
                    now = int(time.time())
                    db.execute("INSERT INTO events SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM events WHERE app=? AND at=?)",
                               (uid,now,kind,line,uid,now))
                    db.execute("DELETE FROM events WHERE app=? AND rowid NOT IN (SELECT rowid FROM events WHERE app=? ORDER BY rowid DESC LIMIT 100)",(uid,uid))
                return self.respond({})
            if data.get("action") or self.path == "/assist":
                if data["action"]=="publish":
                    return self.respond(providers.publish(data["key"]))
                uid = int(data["id"])
                with lock:
                    evidence = dict(checks=db.execute("SELECT * FROM checks WHERE app=? ORDER BY rowid DESC LIMIT 10",(uid,)).fetchall(),
                                    errors=db.execute("SELECT * FROM events WHERE app=? ORDER BY rowid DESC LIMIT 10",(uid,)).fetchall())
                if not any(evidence.values()):
                    raise ValueError("No evidence collected yet")
                if data["action"]=="prepare":
                    return self.respond(providers.prepare(evidence))
                return self.respond(dict(text=providers.ai(evidence)["analysis"]))
            with lock, db:
                if "locate" in data:
                    db.execute("INSERT OR REPLACE INTO regions VALUES(?,?)",(int(data["locate"]),str(data["city"])[:40]))
                elif "remove" in data:
                    db.execute("DELETE FROM events WHERE app=?", (data["remove"],))
                    db.execute("DELETE FROM regions WHERE app=?", (data["remove"],))
                    db.execute("DELETE FROM apps WHERE id=?", (data["remove"],))
                    db.execute("DELETE FROM checks WHERE app=?", (data["remove"],))
                else:
                    name, url = data["name"].strip(), data["url"].strip()
                    endpoint(url)
                    if not 1 <= len(name) <= 50 or db.execute("SELECT count(*) FROM apps").fetchone()[0]>=30:
                        raise ValueError("Enter a name. Maximum 30 apps.")
                    cur = db.execute("INSERT INTO apps(name,url) VALUES(?,?)", (name,url))
                    db.execute("INSERT INTO regions VALUES(?,?)",(cur.lastrowid,str(data.get("city",""))[:40]))
            wake.set()
            self.respond({})
        except sqlite3.IntegrityError:
            self.respond("Already connected", 409)
        except (IndexError, OverflowError, ValueError, KeyError, TypeError, AttributeError) as error:
            self.respond(str(error), 400)


class PublicHandler(Handler):
    """Optional listener for a TLS proxy. Never expose the dashboard here."""
    def do_GET(self):
        if self.path not in ("/status.html", "/status.json", "/sdk.js"):
            return self.respond({},404)
        return super().do_GET()

    def do_POST(self):
        if not re.fullmatch(r"/events/[0-9]{1,12}", self.path):
            return self.respond({},403)
        return super().do_POST()


if __name__ == "__main__":
    if os.getenv("PUBLIC_PORT"):
        public = ThreadingHTTPServer(("127.0.0.1", int(os.environ["PUBLIC_PORT"])), PublicHandler)
        threading.Thread(target=public.serve_forever, daemon=True).start()
    threading.Thread(target=monitor, daemon=True).start()
    ThreadingHTTPServer(("127.0.0.1", int(os.getenv("PORT", "8000"))), Handler).serve_forever()

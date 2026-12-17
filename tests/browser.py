"""Run from the repository root with Playwright and Chromium installed."""
import shutil
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright


class Pages(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def check(site, report):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=shutil.which("chromium"))
        context = browser.new_context(viewport={"width": 375, "height": 850},
                                      permissions=["notifications"])
        tab = context.new_page()
        errors = []
        tab.on("pageerror", lambda exc: errors.append(str(exc)))
        tab.set_default_timeout(8000)
        tab.goto(site)
        tab.wait_for_function("navigator.serviceWorker.controller != null")
        tab.click("#alerts")
        tab.check("#pushAlerts")
        tab.click("#applyAlerts")
        tab.wait_for_selector("dialog", state="hidden")
        # Record delivery calls without sending a system notification.
        tab.evaluate("""window.sent = [];
            ServiceWorkerRegistration.prototype.showNotification = async title => window.sent.push(title); void 0""")
        status = 500

        def reply(route):
            route.fulfill(status=status, body="check",headers={"Access-Control-Allow-Origin":"*"})

        tab.route("https://service.example/health", reply)
        tab.click("nav button")
        tab.fill("[name=name]", "Shop")
        tab.fill("[name=url]", "https://service.example/health")
        tab.fill("[name=interval]", "15")
        tab.click("form button")
        tab.wait_for_selector("#emergency")
        tab.wait_for_function("window.sent.length === 1")
        assert tab.evaluate("window.sent[0]") == "Shop · Failed"
        assert "0.00%" in tab.inner_text("#metrics")
        tab.click("#rules")
        tab.fill("[name=limit]", "3000")
        tab.click("dialog form button")
        assert tab.evaluate("live[0].limit") == 3000
        status = 200
        tab.evaluate("live[0].history.at(-1)[0] -= 16; checkBrowser(live[0])")
        tab.wait_for_selector("#recovery")
        tab.wait_for_function("window.sent.length === 2")
        assert tab.evaluate("window.sent[1]") == "Shop · Recovered"
        assert "50.00%" in tab.inner_text("#metrics")
        tab.reload()
        tab.wait_for_selector(".Healthy.pill")
        assert tab.evaluate("live[0].interval === 15 && live[0].limit === 3000")
        tab.click("#incidents")
        assert "Recovered" in tab.inner_text("dialog")
        tab.keyboard.press("Escape")
        tab.click("#doctor")
        assert "Shop" in tab.inner_text("dialog") and "50.00%" in tab.inner_text("dialog")
        tab.keyboard.press("Escape")
        assert tab.evaluate("document.documentElement.scrollWidth") == 375
        with tab.expect_download() as download:
            tab.click("#pdf")
        download.value.save_as(report)
        if shutil.which("pdfinfo"):
            import subprocess
            subprocess.run(["pdfinfo", report],check=True)
        assert report.read_bytes().startswith(b"%PDF-")
        context.set_offline(True)
        tab.reload()
        tab.wait_for_selector("#warning")
        assert "Offline" in tab.inner_text("#warning")
        assert "50.00%" in tab.inner_text("#metrics")
        assert not errors, errors
        browser.close()


if __name__ == "__main__":
    with TemporaryDirectory() as tmp:
        root = Path(tmp)
        app = root / "Watch-tower"
        app.mkdir()
        for pattern in ("*.js", "*.html", "*.css", "*.webmanifest", "*.png"):
            for asset in Path.cwd().glob(pattern):
                shutil.copy(asset, app)
        # Exercise the Pages code path on a secure localhost origin.
        script = app / "extra.js"
        script.write_text(script.read_text().replace('location.hostname.endsWith(".github.io")', 'true'))
        with ThreadingHTTPServer(("127.0.0.1", 0), lambda *args: Pages(*args, directory=tmp)) as http:
            threading.Thread(target=http.serve_forever, daemon=True).start()
            try:
                check(f"http://127.0.0.1:{http.server_port}/Watch-tower/", root / "result.pdf")
                print("Browser monitoring and offline checks passed")
            finally:
                http.shutdown()

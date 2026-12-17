"""Check the dashboard with two simulated identities and isolated remote saves."""
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

FAKE = """
supabaseServices = async () => {
  const uid=sessionStorage.testUser;
  return {
    linkError:new URL(location.href).searchParams.get("testError"),
    verify:async(email,code)=>{
      if(code!=="12345678")throw Error();
      sessionStorage.testUser=email.split("@")[0];
    },
    user:uid && {uid,email:uid+"@example.test"},
    login:async email=>{ sessionStorage.testUser=email.split("@")[0]; location.reload() },
    logout:async()=>{delete sessionStorage.testUser},
    owner:async()=>uid==='owner',
    notice:async()=>localStorage.testNotice || "",
    publish:async msg=>{localStorage.testNotice=msg},
    open:async()=>new CloudWorkspace(JSON.parse(localStorage[uid]||'null'),
      async(payload,rev)=>{
        if((JSON.parse(localStorage[uid]||'{}').revision||0)!==rev)throw Error("conflict");
        localStorage[uid]=JSON.stringify({payload,revision:rev+1});
      },msg=>$("syncState").textContent=msg)
  }
}
"""


def serve(route):
    path = urlsplit(route.request.url).path.split("/")[-1] or "index.html"
    if path == "supabase-config.js":
        return route.fulfill(body="const supabaseConfig={};",content_type="text/javascript")
    if path == "accounts.js":
        return route.fulfill(body=Path(path).read_text()+FAKE,content_type="text/javascript")
    route.fulfill(path=Path(path))


def login(tab, user):
    tab.click("#accountButton")
    tab.fill("[name=email]",user+"@example.test")
    tab.click("#emailForm button")
    tab.get_by_text(user+"@example.test",exact=True).wait_for()


def logout(tab):
    tab.click("#accountButton")
    tab.click("#logout")
    tab.get_by_text("Guest workspace",exact=True).wait_for()


with sync_playwright() as p:
    browser=p.chromium.launch(executable_path="/usr/bin/chromium")
    tab=browser.new_page(service_workers="block")
    tab.set_default_timeout(5000)
    tab.route("https://test.github.io/Watch-tower/**", serve)
    tab.route("https://shop.example/health",lambda r:r.fulfill(status=500,body="test"))
    tab.goto("https://test.github.io/Watch-tower/")
    login(tab,"owner")
    tab.click("#adminButton")
    tab.fill("#announcement","Maintenance tonight")
    tab.click("#publishNotice")
    tab.click("nav button")
    tab.fill("[name=name]","Shop")
    tab.fill("[name=url]","https://shop.example/health")
    tab.click("form button")
    tab.wait_for_selector(".pill.Failed")
    tab.select_option("#theme","Cyberpunk")
    logout(tab)
    assert not tab.locator(".app").count()
    login(tab,"other")
    assert tab.is_hidden("#adminButton")
    assert tab.inner_text("#notice")=="Maintenance tonight"
    assert not tab.locator(".app").count()
    logout(tab)
    login(tab,"owner")
    tab.wait_for_selector(".pill.Failed")
    assert tab.input_value("#theme")=="Cyberpunk"
    tab.click("#incidents")
    assert "Shop" in tab.inner_text("dialog")
    tab.keyboard.press("Escape")
    tab.evaluate("""() => {
      const doc=JSON.parse(localStorage.owner);
      doc.revision++;
      localStorage.owner=JSON.stringify(doc);
    }""")
    tab.select_option("#theme","Light")
    tab.get_by_text("Changes on another device.",exact=False).wait_for()
    assert tab.evaluate('JSON.parse(JSON.parse(localStorage.owner).payload).theme')=="Cyberpunk"
    recovery=browser.new_page(service_workers="block")
    recovery.route("https://test.github.io/Watch-tower/**", serve)
    recovery.goto("https://test.github.io/Watch-tower/?testError=missing_verifier")
    recovery.get_by_text("Open in the original browser").wait_for()
    recovery.click("#newLink")
    recovery.wait_for_selector("#emailForm")
    recovery.goto("https://test.github.io/Watch-tower/?testError=otp_expired")
    recovery.get_by_text("Link expired or already used").wait_for()
    recovery.click("#useCode")
    recovery.fill("[name=email]", "other@example.test")
    recovery.fill("[name=otp]", "00000000")
    recovery.click("#codeForm button")
    recovery.get_by_text("Could not verify", exact=False).wait_for()
    recovery.fill("[name=otp]", "12345678")
    recovery.click("#codeForm button")
    recovery.get_by_text("Account settings").wait_for()
    limited=browser.new_page(service_workers="block")
    limited.route("https://test.github.io/Watch-tower/**", serve)
    limited.goto("https://test.github.io/Watch-tower/")
    limited.evaluate("""emailPanel({login:async()=>{throw {status:429,retryAfter:"180"}}})""")
    limited.fill("[name=email]", "test@example.test")
    limited.click("#emailForm button")
    limited.wait_for_selector("#emailWait")
    assert limited.is_disabled("#emailForm button")
    limited.reload()
    limited.click("#accountButton")
    assert limited.is_disabled("#emailForm button")
    assert limited.evaluate("JSON.parse(localStorage.getItem(emailPauseKey)).until-Date.now()>120000")
    limited.click("#haveCode")
    limited.wait_for_selector("#codeForm")
    browser.close()
    print("Account restore, separation, owner UI and concurrent-write checks passed")

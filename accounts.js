// Guest data stays local. A signed-in workspace is held in memory and written
// to exactly one Supabase row, using its revision to prevent lost edits.
let workspace = localStorage;
let account = null;
let switchingAccount = false;

class CloudWorkspace {
  constructor(data, commit, report) {
    this.values = new Map(Object.entries(data ? JSON.parse(data.payload) : {}));
    this.revision = data?.revision ?? 0;
    this.commit = commit;
    this.report = report;
    this.dirty = false;
  }
  getItem(key) {
    return this.values.get(key) ?? null;
  }
  setItem(key, value) {
    if (this.values.get(key) === value) return;
    this.values.set(key, value);
    this.schedule();
  }
  removeItem(key) {
    if (this.values.delete(key)) this.schedule();
  }
  schedule() {
    this.dirty = true;
    this.report("Saving…");
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush().catch(() => {}), 350);
  }
  async flush() {
    clearTimeout(this.timer);
    if (this.pending) return this.pending;
    this.pending = this.writeChanges();
    try {
      await this.pending;
    } finally {
      this.pending = null;
    }
  }
  async writeChanges() {
    while (this.dirty) {
      this.dirty = false;
      try {
        await this.commit(
          JSON.stringify(Object.fromEntries(this.values)),
          this.revision,
        );
        this.revision++;
      } catch (error) {
        this.dirty = true;
        this.report(
          error.message === "conflict"
            ? "Changes on another device. Reload before editing."
            : "Unsaved · Check connection and retry.",
        );
        throw error;
      }
    }
    this.report("Saved to account");
  }
}

async function supabaseServices({ url, key }, force = false) {
  if (
    !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(url) ||
    !key.startsWith("sb_publishable_")
  )
    throw Error("Invalid public Supabase configuration");
  // Defer the SDK for guests so offline monitoring history stays accessible.
  const callback = new URL(location.href);
  const storageKey =
    "sb-" + new URL(url).hostname.split(".")[0] + "-auth-token";
  const fragment = new URLSearchParams(callback.hash.slice(1));
  const callbackError =
    callback.searchParams.get("error_code") ||
    fragment.get("error_code") ||
    callback.searchParams.get("error") ||
    fragment.get("error");
  if (
    !sessionStorage.getItem(storageKey) &&
    !callback.searchParams.has("code") &&
    !callbackError &&
    !force
  ) {
    let pending;
    function connectAuth() {
      return (pending ??= supabaseServices({ url, key }, true).catch(
        (error) => {
          pending = null;
          throw error;
        },
      ));
    }
    return {
      user: null,
      login: async (email) => (await connectAuth()).login(email),
      verify: async (email, token) =>
        (await connectAuth()).verify(email, token),
    };
  }
  if (!window.supabase)
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.crossOrigin = "anonymous";
      script.integrity =
        "sha384-g8TQpKstPpyDTjwOLNQvGR++9KAGGvtxWv+P5XmDd3QZQx1jie8r1hx0gVpD+cdb";
      script.onload = resolve;
      script.onerror = reject;
      script.src =
        "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.95.3/dist/umd/supabase.js";
      document.head.append(script);
    });
  const authStorage = (k) =>
    k === storageKey + "-code-verifier" ? localStorage : sessionStorage;
  let retryAfter;
  const client = window.supabase.createClient(url, key, {
    global: {
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        if (
          response.status === 429 &&
          new URL(response.url).pathname === "/auth/v1/otp"
        ) {
          retryAfter = response.headers.get("Retry-After");
        }
        return response;
      },
    },
    auth: {
      flowType: "pkce",
      // Email links often open a new tab. Share only the PKCE verifier.
      storageKey,
      storage: {
        getItem: (k) => authStorage(k).getItem(k),
        setItem: (k, v) => authStorage(k).setItem(k, v),
        removeItem: (k) => authStorage(k).removeItem(k),
      },
      detectSessionInUrl: false,
    },
  });
  const code = callback.searchParams.get("code");
  let linkError = callbackError;
  if (code || callbackError) {
    history.replaceState(null, "", callback.pathname);
    if (!callbackError) {
      if (!localStorage.getItem(storageKey + "-code-verifier")) {
        linkError = "missing_verifier";
      } else {
        const result = await client.auth.exchangeCodeForSession(code);
        if (result.error) linkError = result.error.code || "exchange_failed";
      }
    }
  }
  const {
    data: { session },
    error,
  } = await client.auth.getSession();
  if (error) throw error;
  const user = session
    ? { uid: session.user.id, email: session.user.email }
    : null;
  const table = () => client.from("wt_workspaces");
  return {
    user,
    linkError,
    async verify(email, token) {
      const { data, error } = await client.auth.verifyOtp({
        email,
        token,
        type: "email",
      });
      if (error) throw error;
      if (!data.session) throw Error("No session");
    },
    async login(email) {
      retryAfter = null;
      const { error } = await client.auth.signInWithOtp({
        email,
        options: {
          emailRedirectTo: new URL("./", location.href).href,
          shouldCreateUser: true,
        },
      });
      if (error?.status === 429)
        throw Object.assign(new Error("Rate limited"), {
          status: 429,
          retryAfter,
        });
      if (error) throw error;
    },
    async logout() {
      const { error } = await client.auth.signOut({ scope: "local" });
      if (error) throw error;
    },
    async open({ uid }) {
      const { data, error } = await table()
        .select("payload,revision")
        .eq("user_id", uid)
        .maybeSingle();
      if (error) throw error;
      async function commit(payload, revision) {
        const changes = { payload, revision: revision + 1 };
        const query =
          revision === 0
            ? table().insert({ user_id: uid, ...changes })
            : table()
                .update(changes)
                .eq("user_id", uid)
                .eq("revision", revision);
        const result = await query.select("revision").maybeSingle();
        if (result.error && result.error.code !== "23505") throw result.error;
        if (!result.data) throw Error("conflict");
      }
      return new CloudWorkspace(
        data,
        commit,
        (message) => ($("syncState").textContent = message),
      );
    },
    async owner() {
      const { data, error } = await client
        .from("wt_owner")
        .select("user_id")
        .maybeSingle();
      return !error && data?.user_id === user.uid;
    },
    async notice() {
      const { data } = await client
        .from("wt_notice")
        .select("message")
        .maybeSingle();
      return data?.message || "";
    },
    async publish(message) {
      const { error } = await client
        .from("wt_notice")
        .update({ message })
        .eq("singleton", true)
        .select("message")
        .single();
      if (error) throw error;
    },
  };
}

function noticePanel(service) {
  openBox(
    "Owner admin",
    `<p>Publish a notice for signed-in users. Clear it by saving an empty message.</p>
    <label>Dashboard notice<input id=announcement maxlength=240></label>
    <button class=primary id=publishNotice>Save notice</button>`,
  );
  $("announcement").value = $("notice").textContent;
  $("publishNotice").onclick = async () => {
    try {
      const message = $("announcement").value.trim();
      await service.publish(message);
      $("notice").textContent = message;
      modal.close();
    } catch {
      $("error").textContent =
        "Not published. Check owner permissions and connection.";
    }
  };
}

function accountPanel(service) {
  openBox(
    "Account settings",
    `<p id=identity></p><small id=uid></small>
    <button id=retrySave>Sync now</button>
    <button id=importGuest>Copy guest apps from this device</button>
    <button id=logout>Sign out</button>`,
  );
  $("identity").textContent = account.email;
  $("uid").textContent = "Account UID · " + account.uid;
  $("retrySave").onclick = async () => {
    try {
      await workspace.flush();
      modal.close();
    } catch {
      $("error").textContent = $("syncState").textContent;
    }
  };
  $("importGuest").onclick = async () => {
    try {
      const guest = JSON.parse(localStorage.getItem(browserKey) || "[]");
      const extra = guest.filter(
        (a) => !live.some((item) => item.url === a.url),
      );
      if (!extra.length) throw Error("No new guest apps on this device.");
      if (extra.length + live.length > 30)
        throw Error("This would exceed 30 apps.");
      if (
        !confirm(
          "Copy " +
            extra.length +
            " guest apps and their history into " +
            account.email +
            "? Only import data you own. The guest copy will remain on this device.",
        )
      )
        return;
      const merged = [...live, ...extra.map(browserApp)];
      for (const app of merged.slice(live.length)) {
        const key = historyKey(app);
        const history = localStorage.getItem(key);
        if (history) workspace.setItem(key, history);
      }
      persistApps(merged);
      browserApps = null;
      await load();
      await workspace.flush();
      modal.close();
    } catch (error) {
      $("error").textContent = error.message;
    }
  };
  $("logout").onclick = async () => {
    switchingAccount = true;
    try {
      try {
        await workspace.flush();
      } catch {
        if (
          !confirm(
            "Some changes are unsaved. Sign out and discard only unsaved changes?",
          )
        )
          return;
      }
      try {
        await service.logout();
      } catch {
        $("error").textContent =
          "Could not sign out. Check your connection and retry.";
        return;
      }
      workspace.dirty = false;
      document.body.replaceChildren();
      location.reload();
    } finally {
      switchingAccount = false;
    }
  };
}

async function checkSignIn(config) {
  if (!config.url) return;
  const status = $("syncState");
  const local = "Guest data stays on this device.";
  try {
    const r = await fetch(new URL("/auth/v1/settings", config.url), {
      headers: { apikey: config.key },
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw Error();
    const { external } = await r.json();
    if (typeof external?.email !== "boolean") throw Error();
    status.textContent = external.email
      ? "Supabase Auth connected · " + local
      : "Supabase Auth connected · Email sign-in disabled. " + local;
    if (!external.email) {
      $("accountButton").textContent = "Email setup pending";
      $("accountButton").onclick = () =>
        openBox(
          "Email sign-in",
          "<p>The site owner needs to enable Email under Authentication → Providers in Supabase.</p>",
        );
    }
  } catch {
    status.textContent = "Supabase Auth unverified · " + local;
  }
}

async function startAccounts() {
  $("accountBar").hidden = false;
  const button = $("accountButton");
  if (!supabaseConfig) {
    button.textContent = "Email login · Setup pending";
    button.onclick = () =>
      openBox(
        "Email sign-in",
        "<p>Email sign-in is awaiting Supabase setup by the site owner. Your existing apps are still saved in this browser.</p>",
      );
    return;
  }
  button.disabled = true;
  const service = await supabaseServices(supabaseConfig);
  account = service.user;
  if (account) localStorage.removeItem(emailPauseKey);
  if (!account) {
    checkSignIn(supabaseConfig);
    button.disabled = false;
    button.onclick = () => emailPanel(service);
    if (service.linkError) linkHelp(service);
    return;
  }
  try {
    workspace = await service.open(account);
  } catch (error) {
    $("accountLabel").textContent = account.email;
    $("syncState").textContent =
      error.code === "PGRST205"
        ? "Signed in · Workspace table missing. Site owner must run supabase.sql."
        : "Signed in · Cloud data unavailable. Reload to retry.";
    button.disabled = false;
    button.textContent = "Sign out";
    button.onclick = async () => {
      await service.logout();
      location.reload();
    };
    return false;
  }
  $("accountLabel").textContent = account.email;
  $("syncState").textContent = "Saved to account";
  button.textContent = "Account settings";
  button.onclick = () => accountPanel(service);
  button.disabled = false;
  if (await service.owner()) {
    $("adminButton").hidden = false;
    $("adminButton").onclick = () => noticePanel(service);
  }
  $("notice").textContent = await service.notice().catch(() => "");
  window.addEventListener("online", () => workspace.flush().catch(() => {}));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) workspace.flush().catch(() => {});
  });
  window.addEventListener("beforeunload", (e) => {
    if (workspace.dirty || workspace.pending) {
      e.preventDefault();
      e.returnValue = true;
    }
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) location.reload();
  });
}

function linkHelp(service) {
  const reason = service.linkError;
  const [title, help] = [
    "otp_expired",
    "flow_state_expired",
    "flow_state_not_found",
  ].includes(reason)
    ? [
        "Link expired or already used",
        "Request a fresh email and use only the newest link. Some email security scanners open one-time links automatically.",
      ]
    : reason === "missing_verifier"
      ? [
          "Open in the original browser",
          "This browser has no matching sign-in request. If your mail app opened its own browser, request a fresh link in Chrome or Safari and open it there on the same device.",
        ]
      : reason === "bad_code_verifier"
        ? [
            "Link doesn’t match this request",
            "Use the latest email in the browser where you requested it. Older requests may have been replaced.",
          ]
        : [
            "Sign-in didn’t finish",
            "Check your connection and request a new link. Open it once in the same browser on this device.",
          ];
  openBox(
    title,
    `<p>${help}</p><button class=primary id=newLink>Request new link</button><button id=useCode>Enter email code</button>`,
  );
  $("newLink").onclick = () => emailPanel(service);
  $("useCode").onclick = () => codePanel(service);
}

function codePanel(service, email = "") {
  openBox(
    "Enter email code",
    `<form id=codeForm><p>Use this option only if your email contains a numeric sign-in code. Never share the code.</p>
  <label>Email address<input type=email name=email autocomplete=email required maxlength=254></label>
  <label>One-time code<input name=otp inputmode=numeric pattern="[0-9]{6,10}" maxlength=10 autocomplete=one-time-code required></label>
  <button class=primary>Verify and sign in</button></form><button id=backEmail>Request a new email</button>`,
  );
  const form = $("codeForm");
  form.elements.email.value = email;
  $("backEmail").onclick = () => emailPanel(service);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const button = form.querySelector("button");
    if (button.disabled) return;
    button.disabled = true;
    try {
      await service.verify(
        form.elements.email.value.trim(),
        form.elements.otp.value,
      );
      location.reload();
    } catch (error) {
      if (!form.isConnected) return;
      button.disabled = false;
      form.elements.otp.value = "";
      $("error").textContent =
        error.status === 429
          ? "Too many attempts. Wait before retrying."
          : "Could not verify this code. Check the email address and use the latest code.";
    }
  };
}

const emailPauseKey = "watch-tower.email-pause";
function pauseEmail(limited, header) {
  const now = Date.now();
  const retry = /^\d+$/.test(header)
    ? now + Number(header) * 1000
    : Date.parse(header);
  const until = Math.max(now + 60000, Number.isFinite(retry) ? retry : 0);
  localStorage.setItem(emailPauseKey, JSON.stringify({ until, limited }));
}

function emailPanel(service) {
  openBox(
    "Sign in with email",
    `<form id=emailForm>
    <p>We’ll email you a secure sign-in link. New here? The same link creates your account.</p>
    <label>Email address<input name=email type=email autocomplete=email maxlength=254 required placeholder="you@example.com"></label>
    <button class=primary>Send sign-in link</button><p id=emailWait hidden></p>
  </form><button id=haveCode>I have an email code</button>`,
  );
  $("haveCode").onclick = () =>
    codePanel(service, $("emailForm").elements.email.value);
  const form = $("emailForm");
  const field = form.elements.email;
  const submit = form.querySelector("button");
  const wait = $("emailWait");
  let sending = false;
  function refresh() {
    const pause = JSON.parse(localStorage.getItem(emailPauseKey) || "{}");
    const seconds = Math.ceil((pause.until - Date.now()) / 1000);
    const paused = seconds > 0;
    wait.hidden = !paused;
    if (paused) {
      wait.textContent = pause.limited
        ? "Supabase has limited email requests. This attempt sent no link. The server limit may last longer than this countdown."
        : "Check your inbox and spam folder before requesting another email.";
    }
    submit.disabled = sending || paused;
    submit.textContent = sending
      ? "Sending…"
      : paused
        ? "Wait " + seconds + "s"
        : "Send sign-in link";
  }
  refresh();
  const timer = setInterval(() => {
    if (!form.isConnected || !modal.open) clearInterval(timer);
    else refresh();
  }, 1000);
  field.focus();
  form.onsubmit = async (event) => {
    event.preventDefault();
    refresh();
    if (submit.disabled) return;
    sending = true;
    refresh();
    field.readOnly = true;
    submit.textContent = "Sending…";
    $("error").textContent = "";
    try {
      await service.login(field.value.trim());
      pauseEmail(false);
      if (!form.isConnected || !modal.open) return;
      openBox(
        "Check your inbox",
        `<p>Check <b>${escapeText(field.value.trim())}</b> for the latest email. Open the link once in this same browser. If your mail app uses a separate browser, copy the link into this browser instead.</p><p>If the email includes a numeric code, enter it here instead of opening the link.</p><button id=useCode>Enter email code</button><button class=primary id=doneEmail>Done</button>`,
      );
      $("useCode").onclick = () => codePanel(service, field.value.trim());
      $("doneEmail").onclick = () => modal.close();
    } catch (error) {
      if (error.status === 429) pauseEmail(true, error.retryAfter);
      if (!form.isConnected) return;
      sending = false;
      $("error").textContent =
        error.status === 429
          ? ""
          : error.code === "email_address_not_authorized"
            ? "The site owner needs to enable email delivery for this address in Supabase."
            : "Could not send a link. Check the address and connection or contact the site owner.";
      field.readOnly = false;
      refresh();
    }
  };
}

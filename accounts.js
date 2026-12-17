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
  if (
    !sessionStorage.getItem(storageKey) &&
    !callback.searchParams.has("code") &&
    !callback.searchParams.has("error") &&
    !force
  ) {
    return {
      user: null,
      login: async () => (await supabaseServices({ url, key }, true)).login(),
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
  const client = window.supabase.createClient(url, key, {
    auth: {
      flowType: "pkce",
      storage: sessionStorage,
      detectSessionInUrl: false,
    },
  });
  const code = callback.searchParams.get("code");
  if (code || callback.searchParams.has("error")) {
    history.replaceState(null, "", callback.pathname);
    if (!code) throw Error("Google sign-in cancelled");
    const { error } = await client.auth.exchangeCodeForSession(code);
    if (error) throw error;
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
    async login() {
      const { data, error } = await client.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: new URL("./", location.href).href,
          skipBrowserRedirect: true,
          queryParams: { prompt: "select_account" },
        },
      });
      if (error) throw error;
      location.assign(data.url);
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
    if (typeof external?.google !== "boolean") throw Error();
    status.textContent = external.google
      ? "Supabase Auth connected · " + local
      : "Supabase Auth connected · Google sign-in disabled. " + local;
    if (!external.google) {
      $("accountButton").textContent = "Google setup pending";
      $("accountButton").onclick = () =>
        openBox(
          "Google sign-in",
          "<p>The site owner needs to enable Google under Authentication → Providers in Supabase.</p>",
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
    button.textContent = "Google login · Setup pending";
    button.onclick = () =>
      openBox(
        "Google sign-in",
        "<p>Google sign-in is awaiting Supabase setup by the site owner. Your existing apps are still saved in this browser.</p>",
      );
    return;
  }
  button.disabled = true;
  const service = await supabaseServices(supabaseConfig);
  account = service.user;
  if (!account) {
    checkSignIn(supabaseConfig);
    button.disabled = false;
    button.onclick = async () => {
      button.disabled = true;
      try {
        await service.login();
      } catch {
        $("syncState").textContent =
          "Sign-in cancelled or unavailable. Please try again.";
        button.disabled = false;
      }
    };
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

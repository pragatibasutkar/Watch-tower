// Guest data stays local. A signed-in workspace is held in memory and written
// to exactly one Firestore document, using its revision to prevent lost edits.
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

async function firebaseServices(config) {
  const base = "https://www.gstatic.com/firebasejs/11.10.0/";
  const [sdk, authApi, dbApi] = await Promise.all(
    ["app", "auth", "firestore"].map(
      (name) => import(base + "firebase-" + name + ".js"),
    ),
  );
  const app = sdk.initializeApp(config);
  const auth = authApi.getAuth(app);
  await authApi.setPersistence(auth, authApi.browserSessionPersistence);
  await auth.authStateReady();
  const db = dbApi.getFirestore(app);
  const provider = new authApi.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return {
    user: auth.currentUser,
    login: () => authApi.signInWithPopup(auth, provider),
    logout: () => authApi.signOut(auth),
    async open(user) {
      const ref = dbApi.doc(db, "workspaces", user.uid);
      const data = (await dbApi.getDocFromServer(ref)).data();
      const commit = (payload, revision) =>
        dbApi.runTransaction(db, async (transaction) => {
          const current = (await transaction.get(ref)).data();
          if ((current?.revision ?? 0) !== revision) throw Error("conflict");
          transaction.set(ref, { payload, revision: revision + 1 });
        });
      return new CloudWorkspace(
        data,
        commit,
        (message) => ($("syncState").textContent = message),
      );
    },
    async owner() {
      try {
        return (
          (
            await dbApi.getDocFromServer(dbApi.doc(db, "private", "owner"))
          ).data()?.uid === auth.currentUser.uid
        );
      } catch {
        return false;
      }
    },
    notice: () =>
      dbApi
        .getDocFromServer(dbApi.doc(db, "site", "notice"))
        .then((doc) => doc.data()?.message || ""),
    publish: (message) =>
      dbApi.setDoc(dbApi.doc(db, "site", "notice"), { message }),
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
      await service.logout();
      workspace.dirty = false;
      document.body.replaceChildren();
      location.reload();
    } finally {
      switchingAccount = false;
    }
  };
}

async function startAccounts() {
  $("accountBar").hidden = false;
  const button = $("accountButton");
  if (!firebaseConfig) {
    button.textContent = "Google login · Setup pending";
    button.onclick = () =>
      openBox(
        "Google sign-in",
        "<p>Google sign-in is awaiting site owner setup. Your existing apps are still saved in this browser.</p>",
      );
    return;
  }
  button.disabled = true;
  const service = await firebaseServices(firebaseConfig);
  account = service.user;
  if (!account) {
    button.disabled = false;
    button.onclick = async () => {
      button.disabled = true;
      try {
        await service.login();
        location.reload();
      } catch {
        $("syncState").textContent =
          "Sign-in cancelled or unavailable. Allow pop-ups and try again.";
        button.disabled = false;
      }
    };
    return;
  }
  workspace = await service.open(account);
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

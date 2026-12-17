// Browser monitoring. Daily totals are independent of the 60-point replay window.
const historyKey = (app) => "watch-tower.history:" + app.url;
const dayNumber = () => Math.floor(Date.now() / 86400000);
const dateLabel = (seconds) => new Date(seconds * 1000).toLocaleString();
let installEvent, soundContext, lastRecovery;
let preferences;
function validRules(interval = 60, limit = 1500) {
  interval = Number(interval);
  limit = Number(limit);
  if (
    !Number.isInteger(interval) ||
    interval < 15 ||
    interval > 3600 ||
    !Number.isInteger(limit) ||
    limit < 100 ||
    limit > 10000
  )
    throw Error("Use 15–3600 seconds and 100–10000 ms.");
  return { interval, limit };
}
function ruleFields({ interval = 60, limit = 1500 }) {
  return `<div class="ruleFields">
    <label>Interval (sec)<input type=number name=interval min=15 max=3600 required value="${interval}"></label>
    <label>Slow above (ms)<input type=number name=limit min=100 max=10000 required value="${limit}"></label></div>`;
}
function persistApps(list) {
  workspace.setItem(
    browserKey,
    JSON.stringify(
      list.map(({ name, url, city, interval, limit }) => ({
        name,
        url,
        city,
        interval,
        limit,
      })),
    ),
  );
}
function restoreHistory(app) {
  const data = JSON.parse(workspace.getItem(historyKey(app)) || "{}");
  // History is also used to draw the inline charts. Only accept monitor-generated values.
  app.history = (data.history || []).filter(
    ([at, state, ms, detail]) =>
      Number.isInteger(at) &&
      ["Healthy", "Slow", "Failed", "Unverified"].includes(state) &&
      (ms === null || Number.isInteger(ms)) &&
      /^(HTTP \d{3}|10s timeout|CORS, redirect or network)$/.test(detail),
  );
  app.days = Object.fromEntries(
    Object.entries(data.days || {}).filter(([, v]) =>
      ["verified", "up", "slow", "unknown", "total"].every(
        (k) => Number.isSafeInteger(v[k]) && v[k] >= 0,
      ),
    ),
  );
  app.incidents = data.incidents || [];
  return app;
}
function warn(text) {
  $("warning").hidden = !text;
  $("warning").textContent = text;
}
function runChecks() {
  if (switchingAccount || !browserApps || !navigator.onLine) return;
  for (const app of browserApps) {
    if (!navigator.locks) {
      checkBrowser(app);
      continue;
    }
    navigator.locks.request(
      (account?.uid||"guest")+":"+historyKey(app),
      { ifAvailable: true },
      async (lock) => {
        if (!lock || !browserApps.includes(app)) return;
        restoreHistory(app);
        await checkBrowser(app);
      },
    );
  }
}
function recordCheck(app) {
  const [at, state, ms, detail] = app.history.at(-1);
  const day = dayNumber();
  const bucket = (app.days[day] ??= {
    verified: 0,
    up: 0,
    slow: 0,
    unknown: 0,
    total: 0,
  });
  if (state === "Unverified") bucket.unknown++;
  else {
    bucket.verified++;
    bucket.total += ms;
    if (state !== "Failed") bucket.up++;
    if (state === "Slow") bucket.slow++;
  }
  for (const key of Object.keys(app.days))
    if (+key < day - 29) delete app.days[key];
  const active = app.incidents.find((item) => !item.end);
  if (state === "Healthy" && active) {
    active.end = at;
    lastRecovery = { app, at };
    notifyChange(app, "Recovered", detail);
  } else if (state === "Failed" || state === "Slow") {
    if (!active) {
      app.incidents.unshift({ start: at, state, detail });
      app.incidents.length = Math.min(100, app.incidents.length);
    } else if (state === "Failed" && active.state !== "Failed") {
      active.state = state;
      active.detail = detail;
    } else if (active.state === state || state === "Slow") {
      // Keep the incident open until a healthy response confirms recovery.
      persistHistory(app);
      return;
    }
    notifyChange(app, state, detail);
    if (state === "Failed" && preferences.emergency) alarm();
  }
  persistHistory(app);
}
function persistHistory({ url, history, days, incidents }) {
  try {
    workspace.setItem(
      historyKey({ url }),
      JSON.stringify({ history, days, incidents }),
    );
  } catch {
    warn("Storage full. Download a report to preserve these results.");
  }
}
async function notifyChange(app, state, detail) {
  if (
    !preferences.notifications ||
    !window.Notification ||
    Notification.permission !== "granted"
  )
    return;
  try {
    const title = app.name + " · " + state;
    const options = { body: detail, icon: "tower-192.png", tag: app.id };
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration?.active)
      await registration.showNotification(title, options);
    else new Notification(title, options);
  } catch {
    warn("Browser notification unavailable. Check site permissions.");
  }
}
function alarm() {
  if (!soundContext || soundContext.state !== "running") return;
  const gain = soundContext.createGain();
  gain.gain.value = 0.06;
  gain.connect(soundContext.destination);
  for (const offset of [0, 0.28]) {
    const tone = soundContext.createOscillator();
    tone.frequency.value = 740;
    tone.connect(gain);
    tone.start(soundContext.currentTime + offset);
    tone.stop(soundContext.currentTime + offset + 0.15);
  }
}
function alertSettings() {
  openBox(
    "Alert settings",
    `<p>Alerts run while this dashboard is active. Browser notifications show the app name and result.</p>
  <label><input type=checkbox id=pushAlerts> Browser notifications</label>
  <label><input type=checkbox id=redAlert> Emergency mode for HTTP failures</label>
  <label><input type=checkbox id=siren> Sound on this tab (plays a test tone)</label>
  <button class=primary id=applyAlerts>Save alerts</button>`,
  );
  $("pushAlerts").checked =
    !!preferences.notifications &&
    window.Notification?.permission === "granted";
  $("redAlert").checked = preferences.emergency;
  $("siren").checked = !!soundContext;
  $("applyAlerts").onclick = async () => {
    try {
      const push = $("pushAlerts").checked;
      if ($("siren").checked) {
        soundContext ??= new AudioContext();
        await soundContext.resume();
        alarm();
      } else {
        soundContext?.close();
        soundContext = null;
      }
      preferences.emergency = $("redAlert").checked;
      preferences.notifications =
        push &&
        !!window.Notification &&
        (await Notification.requestPermission()) === "granted";
      workspace.setItem("watch-tower.alerts", JSON.stringify(preferences));
      renderMonitor();
      if (push && !preferences.notifications) {
        $("pushAlerts").checked = false;
        $("error").textContent =
          "Notifications unavailable. Allow them in browser settings. On iOS, install the app first.";
      } else modal.close();
    } catch (e) {
      $("error").textContent = e.message;
    }
  };
}
function editRules() {
  if (!live.length)
    return openBox(
      "Monitoring rules",
      "<p>Connect an app to set its check interval and response time limit.</p>",
    );
  openBox(
    "Monitoring rules",
    `<form><label>Application<select id=chooseApp></select></label>
    <div id=fields></div><p>Applies to future checks. Requests time out after 10 seconds.</p><button class=primary>Save rules</button></form>`,
  );
  const select = $("chooseApp");
  live.forEach((a) => select.add(new Option(a.name, a.id)));
  const current = () => live.find((a) => a.id === select.value);
  select.onchange = () => ($("fields").innerHTML = ruleFields(current()));
  select.onchange();
  modal.querySelector("form").onsubmit = (e) => {
    e.preventDefault();
    try {
      const form = e.target.elements;
      Object.assign(
        current(),
        validRules(form.interval.value, form.limit.value),
      );
      persistApps(live);
      modal.close();
      snapshot(live);
      render();
      runChecks();
    } catch (error) {
      $("error").textContent = error.message;
    }
  };
}
function incidentLog() {
  const events = live
    .flatMap((a) => a.incidents.map((event) => ({ ...event, name: a.name })))
    .sort((a, b) => b.start - a.start);
  openBox(
    "Incident history",
    events
      .map(
        (e) => `<div class=incident>
    <b>${escapeText(e.name)}</b> · ${escapeText(e.state)} · ${escapeText(e.detail)}
    <small>Started ${dateLabel(e.start)}</small>
    ${e.end ? `<small class=Healthy>Recovered ${dateLabel(e.end)} · ${e.end - e.start}s elapsed</small>` : "<small class=Slow>Awaiting healthy check</small>"}
    </div>`,
      )
      .join("") || "<p>No slow responses or HTTP failures recorded.</p>",
  );
}
function summary(app) {
  const days = Number($("period").value);
  const values = Object.entries(app.days)
    .filter(([key]) => +key > dayNumber() - days && +key <= dayNumber())
    .map(([, v]) => v);
  const sum = (key) => values.reduce((s, v) => s + v[key], 0);
  const verified = sum("verified"),
    up = sum("up");
  return {
    verified,
    up,
    slow: sum("slow"),
    unknown: sum("unknown"),
    uptime: verified ? ((100 * up) / verified).toFixed(2) + "%" : "—",
    mean: verified ? Math.round(sum("total") / verified) + " ms" : "—",
  };
}
function advice(app) {
  const stats = summary(app),
    recommendations = [];
  if (issue(app)) recommendations.push(diagnose(app).solution);
  if (stats.verified > stats.up)
    recommendations.push(
      `${stats.verified - stats.up} unsuccessful checks. Compare incident times with releases and server logs.`,
    );
  if (stats.slow)
    recommendations.push(
      `${stats.slow} slow checks. Compare dependency timings against your current ${app.limit} ms limit.`,
    );
  if (stats.unknown)
    recommendations.push(
      "Some results were unreadable. Check network access, redirects and CORS.",
    );
  if (stats.verified < 5)
    recommendations.push(
      "Collect at least five verified checks before assessing reliability.",
    );
  return recommendations.length
    ? recommendations
    : [
        "All verified checks in this period were healthy. Keep monitoring for changes.",
      ];
}
function doctor() {
  openBox(
    "Application Doctor",
    live
      .map((a) => {
        const s = summary(a);
        return `<div class=incident><h2>${escapeText(a.name)} · ${score(a)}</h2>
      <p>${latest(a)[1]} · ${s.uptime} uptime · ${s.mean} average</p>
      <small>${s.verified} verified · ${s.unknown} unreadable · Every ${a.interval}s · Limit ${a.limit} ms</small>
      <ul>${advice(a)
        .map((item) => "<li>" + escapeText(item) + "</li>")
        .join("")}</ul></div>`;
      })
      .join("") || "<p>Connect your first app to collect health data.</p>",
  );
  if (live.length)
    $("error").textContent =
      "Score uses the last 60 checks. Recommendations use the latest check and selected UTC reporting period.";
}
function renderMonitor() {
  const failures = live.filter((a) => latest(a)[1] === "Failed");
  const emergency = preferences.emergency && failures.length > 0;
  document.body.classList.toggle("critical", emergency);
  $("emergency").hidden = !emergency;
  $("emergency").textContent =
    "Emergency · Latest HTTP check failed for " +
    failures.map((a) => a.name).join(", ");
  $("recovery").hidden =
    !lastRecovery ||
    !live.includes(lastRecovery.app) ||
    latest(lastRecovery.app)[1] !== "Healthy";
  if (lastRecovery)
    $("recovery").textContent =
      lastRecovery.app.name + " recovered · " + dateLabel(lastRecovery.at);
  $("analytics").hidden = !live.length || cutoff !== null;
  $("metrics").innerHTML =
    live
      .map((a) => {
        const s = summary(a);
        return `<div class=metric><b>${escapeText(a.name)}</b><span>${s.uptime} uptime</span><span>${s.mean} avg</span>
    <span>${s.up}/${s.verified} up · ${s.unknown} unreadable</span></div>`;
      })
      .join("") +
    "<small>UTC calendar days · Slow responses count as up. Unreadable checks and gaps are excluded.</small>";
}
function startMonitor() {
  preferences = JSON.parse(workspace.getItem("watch-tower.alerts") || '{"emergency":true}');
  $("browserTools").hidden = false;
  $("alerts").onclick = alertSettings;
  $("rules").onclick = editRules;
  $("doctor").onclick = doctor;
  $("incidents").onclick = incidentLog;
  $("period").onchange = renderMonitor;
  $("pdf").onclick = downloadReport;
  window.addEventListener("storage", (e) => {
    if(account)return;
    if (e.key === browserKey) {
      browserApps = null;
      load();
    } else if (e.key?.startsWith("watch-tower.history:") && browserApps) {
      browserApps.forEach(restoreHistory);
      snapshot(browserApps);
      render();
    }
  });
  const offline = () => {
    if (!navigator.onLine)
      warn("Offline · Showing saved results. Checks paused.");
    else if ($("warning").textContent.startsWith("Offline")) warn("");
  };
  offline();
  window.addEventListener("offline", offline);
  window.addEventListener("online", () => {
    offline();
    runChecks();
  });
  if ("serviceWorker" in navigator)
    navigator.serviceWorker
      .register("./sw.js")
      .catch(() => warn("Offline installation unavailable in this browser."));
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    installEvent = e;
  });
  $("install").hidden = matchMedia("(display-mode: standalone)").matches;
  window.addEventListener("appinstalled", () => ($("install").hidden = true));
  $("install").onclick = async () => {
    if (installEvent) {
      await installEvent.prompt();
      installEvent = null;
    } else
      openBox(
        "Install Watch Tower",
        "<p>In Chrome or Edge, choose Install app from the browser menu when available. On iPhone or iPad, use Safari → Share → Add to Home Screen.</p><p>Installation keeps the dashboard available offline. Monitoring requires an active window and internet connection.</p>",
      );
  };
}

// Render one sheet per service. Canvas preserves browser fonts for multilingual app names.
function reportImage(app) {
  const canvas = document.createElement("canvas");
  canvas.width = 1190;
  canvas.height = 1684;
  const ctx = canvas.getContext("2d");
  ctx.scale(2, 2);
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, 595, 842);
  ctx.fillStyle = "#101925";
  ctx.fillRect(0, 0, 595, 118);
  function text(value, y, size = 12, color = "#26374a") {
    ctx.font = size + "px sans-serif";
    ctx.fillStyle = color;
    ctx.fillText(value, 36, y, 520);
  }
  text("WATCH TOWER    /    HEALTH REPORT", 38, 12, "#58ebc2");
  text(app.name, 85, 26, "white");
  const s = summary(app);
  text(
    new Date().toISOString() +
      "   ·   " +
      $("period").selectedOptions[0].text +
      " (UTC)",
    148,
  );
  text(
    "Health " +
      score(app) +
      "    ·    Uptime " +
      s.uptime +
      "    ·    Average " +
      s.mean,
    186,
    18,
  );
  text(
    `${s.verified} verified   /   ${s.up} up   /   ${s.slow} slow   /   ${s.unknown} unreadable`,
    212,
  );
  text(`Check interval ${app.interval}s   /   Slow above ${app.limit} ms`, 232);
  text("Application Doctor", 280, 18);
  let y = 308;
  for (const tip of advice(app)) {
    let line = "•";
    for (const word of tip.split(" ")) {
      if (ctx.measureText(line + " " + word).width > 510) {
        text(line, y);
        y += 17;
        line = " ";
      }
      line += " " + word;
    }
    text(line, y);
    y += 24;
  }
  text("Recent incidents · latest five", 570, 18);
  if (!app.incidents.length) text("No incidents recorded.", 600);
  app.incidents
    .slice(0, 5)
    .forEach((e, i) =>
      text(
        `${new Date(e.start * 1000).toISOString()}   ${e.state}   ${e.detail}   ${e.end ? "Recovered after " + (e.end - e.start) + "s" : "Open"}`,
        600 + i * 25,
      ),
    );
  text(
    "Score uses recent checks. Uptime excludes unreadable checks and unobserved time.",
    770,
    11,
  );
  text(
    "Observed recovery times can include gaps while the dashboard was closed.",
    790,
    11,
  );
  return Uint8Array.from(
    atob(canvas.toDataURL("image/jpeg", 0.92).split(",")[1]),
    (c) => c.charCodeAt(0),
  );
}
// A PDF catalog and page tree followed by a page, JPEG and drawing stream per app.
function downloadReport() {
  if (!live.length) return;
  const parts = [],
    offsets = [0];
  let size = 0;
  function append(value) {
    parts.push(value);
    size += value.length;
  }
  function object(number, body, bytes) {
    offsets[number] = size;
    append(number + " 0 obj\n<< " + body);
    if (bytes) {
      append(" /Length " + bytes.length + " >>\nstream\n");
      append(bytes);
      append("\nendstream");
    } else append(" >>");
    append("\nendobj\n");
  }
  append("%PDF-1.4\n");
  object(1, "/Type /Catalog /Pages 2 0 R");
  object(
    2,
    "/Type /Pages /Count " +
      live.length +
      " /Kids [" +
      live.map((_, i) => 3 + i * 3 + " 0 R").join(" ") +
      "]",
  );
  live.forEach((app, i) => {
    const n = 3 + 3 * i;
    object(
      n,
      `/Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Sheet ${n + 1} 0 R >> >> /Contents ${n + 2} 0 R`,
    );
    object(
      n + 1,
      "/Type /XObject /Subtype /Image /Width 1190 /Height 1684 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode",
      reportImage(app),
    );
    object(n + 2, "", "q 595 0 0 842 0 0 cm /Sheet Do Q");
  });
  const start = size;
  append("xref\n0 " + offsets.length + "\n0000000000 65535 f \n");
  offsets
    .slice(1)
    .forEach((n) => append(String(n).padStart(10, "0") + " 00000 n \n"));
  append(
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`,
  );
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(parts, { type: "application/pdf" }));
  link.download =
    "Watch-Tower-" + new Date().toISOString().slice(0, 10) + ".pdf";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

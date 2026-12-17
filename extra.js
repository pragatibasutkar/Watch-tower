const staticSite =
  location.hostname.endsWith(".github.io") || location.protocol === "file:";

const cities = {
  London: [51, -0.1],
  Mumbai: [19, 73],
  Berlin: [52, 13],
  Singapore: [1, 104],
  Paris: [49, 2],
  "New York": [41, -74],
  "San Francisco": [38, -122],
  Sydney: [-34, 151],
  Tokyo: [36, 140],
  "São Paulo": [-24, -47],
  "Cape Town": [-34, 18],
  Dubai: [25, 55],
  Bengaluru: [13, 78],
  Delhi: [29, 77],
  Toronto: [44, -79],
  Seattle: [48, -122],
  Lagos: [6, 3],
};
let live = [],
  cutoff = null,
  times = [];
function initTools() {
  const theme = $("theme");
  theme.value = workspace.getItem("theme") || "Dark";
  document.body.dataset.theme = theme.value;
  theme.onchange = () => {
    document.body.dataset.theme = theme.value;
    workspace.setItem("theme",theme.value);
  };
  $("rewind").oninput = (e) => {
    cutoff = +e.target.value === times.length ? null : times[e.target.value];
    snapshot(live);
    render();
  };
}
function snapshot(data) {
  live = data;
  times = [
    ...new Set(
      data.flatMap((a) => [...a.history, ...(a.errors || [])].map((h) => h[0])),
    ),
  ].sort((a, b) => a - b);
  $("rewind").max = times.length;
  $("rewind").disabled = !times.length;
  document.querySelectorAll(".controls button").forEach(button => button.disabled = !data.length);
  $("rewind").value =
    cutoff === null ? times.length : Math.max(0, times.indexOf(cutoff));
  $("stamp").textContent =
    cutoff === null
      ? !times.length
        ? "—"
        : "Live"
      : new Date(cutoff * 1000).toLocaleString();
  const past = (h) => cutoff === null || h[0] <= cutoff;
  apps = data.map((a) => ({
    ...a,
    history: a.history.filter(past),
    errors: (a.errors || []).filter(past),
  }));
}
function recent(a) {
  return a.errors?.filter((e) => e[0] >= (cutoff ?? Date.now() / 1000) - 300)
    .length;
}
function score(a) {
  const h = a.history.filter(x => x[1] !== "Unverified");
  if (!h.length) return "Unrated";
  return (
    Math.max(
      0,
      Math.round(
        h.reduce(
          (v, x) => v + (x[1] === "Healthy" ? 100 : x[1] === "Slow" ? 50 : 0),
          0,
        ) / h.length,
      ) - Math.min(30, 5 * (recent(a) || 0)),
    ) + "/100"
  );
}
function decorate() {
  if (modal.open && modal.dataset.live && $("events")) {
    const current = apps.find((a) => String(a.id) === modal.dataset.live);
    if (current)
      $("events").textContent =
        eventList(current) || "No reports in this view.";
  }
  const bad = apps.some(
    (a) => recent(a) || ["Failed", "Blocked"].includes(latest(a)[1]),
  );
  document.body.style.setProperty(
    "--signal",
    bad
      ? "#ff657b"
      : apps.some(issue)
        ? "#ffbd55"
        : !apps.length || apps.some((a) => !a.history.length || latest(a)[1]==="Unverified")
          ? "#94b9ff"
          : "#56ffcd",
  );
  if (cutoff !== null)
    $("mode").textContent = "HISTORY";
}
function chart(a) {
  const h = a.history.slice(-30),
    max = Math.max(250, ...h.map((x) => x[2]));
  const pts = h.map((x, i) => [
    3 + (194 * i) / Math.max(1, h.length - 1),
    37 - (33 * x[2]) / max,
  ]);
  return `<svg class=pulse viewBox="0 0 200 40" preserveAspectRatio="none" aria-label="Response times in milliseconds"><path fill="none" stroke="currentColor" stroke-width="1.6" class="${latest(a)[1]}" d="${pts.map(([x, y], i) => (h[i][2] == null ? "" : (i && h[i - 1][2] != null ? "L" : "M") + x + " " + y)).join(" ")}"/>${pts.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="2" fill="currentColor" class="${h[i][1]}"><title>${new Date(h[i][0] * 1000).toLocaleString()} · ${h[i][2] ?? "—"} ms · ${h[i][1]}</title></circle>`).join("")}</svg>`;
}
function eventList(a) {
  return a.errors
    .map(
      ([t, k, l]) =>
        new Date(t * 1000).toLocaleString() + " · " + k + " · line " + l,
    )
    .join("\n");
}
function extras(a) {
  if ($("promptText") && recent(a))
    $("promptText").textContent +=
      " Investigate frontend errors separately. " + eventList(a);
  if (staticSite) {
    $("error").insertAdjacentHTML("beforebegin", `<p>Health ${score(a)} · Browser check</p>${chart(a)}`);
    return;
  }
  $("error").insertAdjacentHTML(
    "beforebegin",
    `<p>Health ${score(a)} · ${escapeText(a.city || "Location unset")}</p>${chart(a)}<h2>Browser errors</h2><pre id=events></pre>`,
  );
  $("events").textContent = eventList(a) || "No reports in this view.";
  if (cutoff !== null) {
    $("remove")?.setAttribute("hidden", "");
    $("error").textContent =
      "SDK and provider actions are available on live apps.";
    return;
  }
  modal.dataset.live = a.id;
  $("error").insertAdjacentHTML(
    "beforebegin",
    `<label>Deployment city<select id=city><option value="">Unspecified</option></select></label><details><summary>Install browser SDK</summary><pre id=snippet></pre><small>Configure PUBLIC_ORIGIN to point to your HTTPS collector before installing.</small></details>
 <button id=analysis>Analyze with AI</button><button id=prepare>Preview GitHub fix</button><pre hidden id=result></pre><button hidden id=publish>Create draft pull request</button>`,
  );
  Object.keys(cities).forEach((c) =>
    $("city").add(new Option(c, c, false, c === a.city)),
  );
  $("city").onchange = (e) => save({ locate: a.id, city: e.target.value });
  $("snippet").textContent =
    `<script defer src="${a.publicOrigin || location.origin}/sdk.js" data-app="${a.id}"></script>`;
  const output = $("result"),
    publish = $("publish");
  async function assist(action, key) {
    output.hidden = false;
    publish.hidden = true;
    output.textContent = "Working…";
    try {
      const r = await fetch("/assist", {
        method: "POST",
        headers: { "X-Tower": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ id: a.id, action, key }),
      });
      const data = await r.json();
      output.textContent = data.text || String(data);
      if (data.key) {
        publish.hidden = false;
        publish.onclick = () =>
          confirm(
            "Create a branch and draft PR with this edit? Repository workflows may run.",
          ) && assist("publish", data.key);
      }
    } catch {
      output.textContent = "Provider request failed.";
    }
  }
  $("analysis").onclick = () =>
    confirm("Send recent checks and error categories to OpenAI?") &&
    assist("analysis");
  $("prepare").onclick = () =>
    confirm(
      "Send the configured GitHub source file and recent incident data to OpenAI?",
    ) && assist("prepare");
}
function statusPage() {
  const url = new URL(
    "status.html",
    live[0]?.publicOrigin
      ? live[0].publicOrigin + "/"
      : location.href,
  );
  if (staticSite || cutoff !== null)
    url.hash = encodeURIComponent(
      JSON.stringify({
        rows: apps.map((a) => [a.name, latest(a)[1], latest(a)[0]]),
      }),
    );
  window.open(url, "_blank", "noopener");
}
function globe() {
  openBox(
    "Deployment globe",
    '<canvas width=800 height=800 aria-label="Drag to rotate deployment globe"></canvas><select id=focusCity aria-label="Focus deployment"></select><p>Drag to rotate or select a deployment. Locations are entered manually.</p>',
  );
  const canvas = modal.querySelector("canvas"),
    ctx = canvas.getContext("2d"),
    rad = Math.PI / 180;
  let lon = 35,
    lat = 22;
  const outlines = earth.arcs.map((arc) => {
    let x = 0,
      y = 0;
    const { scale, translate } = earth.transform;
    return arc.map(([dx, dy]) => [
      (y += dy) * scale[1] + translate[1],
      (x += dx) * scale[0] + translate[0],
    ]);
  });
  function project([a, b]) {
    const u = a * rad,
      v = (b - lon) * rad,
      t = lat * rad,
      z = Math.cos(u) * Math.cos(v);
    return [
      400 + 348 * Math.cos(u) * Math.sin(v),
      400 - 348 * (Math.sin(u) * Math.cos(t) - z * Math.sin(t)),
      Math.sin(u) * Math.sin(t) + z * Math.cos(t),
    ];
  }
  function line(points, color) {
    ctx.beginPath();
    let visible = false;
    for (const point of points) {
      const [x, y, z] = project(point);
      if (z >= 0) visible ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      visible = z >= 0;
    }
    ctx.strokeStyle = color;
    ctx.stroke();
  }
  function draw() {
    ctx.clearRect(0, 0, 800, 800);
    const g = ctx.createRadialGradient(250, 230, 20, 400, 400, 350);
    g.addColorStop(0, "#215873");
    g.addColorStop(1, "#061629");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(400, 400, 348, 0, 7);
    ctx.fill();
    ctx.strokeStyle = "#59e1cf";
    ctx.stroke();
    for (let i = -180; i < 180; i += 20) {
      line(
        Array.from({ length: 91 }, (_, j) => [j * 2 - 90, i]),
        "#275166",
      );
      if (Math.abs(i) < 90)
        line(
          Array.from({ length: 181 }, (_, j) => [i, j * 2]),
          "#275166",
        );
    }
    outlines.forEach((p) => line(p, "#67b3ba"));
    apps.forEach((a) => {
      if (!cities[a.city]) return;
      const [x, y, z] = project(cities[a.city]);
      if (z < 0) return;
      ctx.fillStyle = issue(a) ? "#ff7383" : "#4ef7c1";
      ctx.beginPath();
      ctx.arc(x, y, 10, 0, 7);
      ctx.fill();
    });
  }
  const select = $("focusCity");
  select.add(new Option("Focus an app", ""));
  apps.forEach((a, i) =>
    select.add(
      new Option(
        a.name + " · " + (a.city || "Unplaced") + " · " + latest(a)[1],
        i,
      ),
    ),
  );
  select.onchange = () => {
    const city = cities[apps[select.value]?.city];
    if (city) {
      [lat, lon] = city;
      draw();
    }
  };
  canvas.onpointerdown = (e) => canvas.setPointerCapture(e.pointerId);
  canvas.onpointermove = (e) => {
    if (canvas.hasPointerCapture(e.pointerId)) {
      lon -= e.movementX * 0.5;
      lat = Math.max(-85, Math.min(85, lat + e.movementY * 0.5));
      draw();
    }
  };
  draw();
}

// Browser-only checks for GitHub Pages. Persist definitions, never synthetic results.
const browserKey = "watch-tower.apps.v1";
const checking = new Set();
let browserApps;
function browserApp({name, url, city, interval, limit}) {
  name = name.trim();
  const target = new URL(url.trim());
  if (!name || name.length > 50) throw Error("Enter an app name.");
  if (target.protocol !== "https:" || !target.hostname.includes(".") ||
      target.port || target.username || target.password || target.search ||
      target.hash || target.hostname.endsWith(".local") || /^\d+\.\d+\.\d+\.\d+$/.test(target.hostname))
    throw Error("Use a public HTTPS hostname without credentials, query, fragment or custom port.");
  const app = {id:crypto.randomUUID(),name,url:target.href,city,...validRules(interval,limit)};
  return restoreHistory(app);
}
function saveBrowser(data) {
  const next = browserApps.filter(a => a.id !== data.remove);
  if (!data.remove) {
    const app = browserApp(data);
    if (next.some(a=>a.url===app.url)) throw Error("Already connected.");
    if (next.length >= 30) throw Error("Maximum 30 apps.");
    next.push(app);
  }
  persistApps(next);
  if(data.remove) workspace.removeItem(historyKey(browserApps.find(a=>a.id===data.remove)));
  browserApps = next;
  cutoff = null;
  limited = false;
  modal.close();
  load();
}
async function checkBrowser(app) {
  if (checking.has(app.id) || Date.now()/1000 - (app.history.at(-1)?.[0] ?? 0) < app.interval) return;
  checking.add(app.id);
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(()=>controller.abort(),10000);
  let result;
  try {
    const response = await fetch(app.url,{credentials:"omit",cache:"no-store",
      redirect:"error",referrerPolicy:"no-referrer",signal:controller.signal});
    const ms = Math.round(performance.now()-started);
    result = [response.ok ? (ms>app.limit?"Slow":"Healthy") : "Failed",ms,"HTTP "+response.status];
    response.body?.cancel().catch(()=>{});
  } catch {
    result = ["Unverified",null,controller.signal.aborted?"10s timeout":"CORS, redirect or network"];
  } finally {
    clearTimeout(timer);
    checking.delete(app.id);
  }
  if (switchingAccount || !browserApps.includes(app)) return;
  app.history.push([Math.floor(Date.now()/1000),...result]);
  if (app.history.length>60) app.history.shift();
  recordCheck(app);
  snapshot(browserApps);
  render();
}

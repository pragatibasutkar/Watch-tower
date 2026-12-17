# Watch Tower

See [Google login and owner-only admin setup](ACCOUNTS.md) for optional cloud accounts on GitHub Pages.

Run `python server.py` with Python 3.10+ and curl installed. Open
`http://127.0.0.1:8000` locally. Run tests with `python -m unittest -v`.

Select **Connect app** and provide a name and a public HTTPS health URL
you have permission to monitor. Use a safe GET endpoint on port 443 without
credentials, query parameters or redirects. For mobile or desktop apps,
monitor their backend. The dashboard starts empty.

The server checks up to 30 apps roughly once a minute while running, even
with the tab closed. SQLite stores the last 60 results per app in tower.db.
The dashboard shows 30 checks and refreshes every five seconds. Response
time measures time to first byte. A 2xx response over 1500 ms is slow.
Other status codes, network errors and 10-second timeouts trigger issues.
Use **Fix prompt** to copy diagnostic guidance into a coding assistant.
Prompts are templates. Review them before sharing endpoint information.
Select an app name to remove it and its history.

## Network and privacy

Keep this single-user server on loopback. It has no user authentication.
Direct checks require public IPv4 DNS and outbound HTTPS. On managed networks
that require a trusted HTTPS proxy, allow the destination in network settings
and explicitly opt in to proxy-side DNS for trusted public hosts at startup.
For example, with HTTPS_PROXY already configured, run

    TOWER_PROXY_HOSTS=registry.npmjs.org python server.py

Use comma-separated exact hostnames. The proxy must enforce public-only
routing for these hosts. Other hosts still use direct connections. Network
restrictions can produce failures even when the app is healthy.

## Observatory features

Use `PORT=3100 python server.py` if port 8000 is occupied. GitHub Pages
runs browser checks while the tab is active. Connect app saves public HTTPS
URLs in local storage. History persists on this device. Cross-origin endpoints
must allow CORS. Unreadable results are marked Unverified and excluded from
scores. For a same-origin check, use the published dashboard URL with the
trailing slash. Run the Python service for continuous checks and integrations.
Pick a deployment city when connecting or in app details. Drag the globe
to rotate it. Outlines use Natural Earth data from world-atlas 2.0.2.
Themes persist locally. The lighthouse signals failures or recent JS
errors in red, slow responses in amber and healthy checks in mint.

Scores average the retained checks (healthy 100, slow 50, otherwise 0)
and subtract five points per retained browser error in the preceding
five minutes, up to 30 points. Charts show 30 samples. Replay uses the
latest available check per app at the selected time. It retains up to
60 checks and displays the newest 20 browser events per app. In replay mode the status link is a snapshot with names and states in
its URL. Treat snapshots as editable and share only approved names.

## Public status and SDK

Keep the dashboard private. To enable the separate public listener run
`PORT=3100 PUBLIC_PORT=3102 PUBLIC_ORIGIN=https://status.example.org python server.py`
with your own hostname. Route HTTPS through a rate-limited reverse proxy
to loopback port 3102 only. Never forward the admin port. The public
listener serves /status.html, /status.json, /sdk.js and event ingestion.
It publishes all checked app names, latest states and check times.
Share /status.html for automatic 30-second updates.

In app details expand Install browser SDK and paste the script into
the monitored website. Its HTTPS origin must match the health endpoint
origin. Allow the collector in script-src and connect-src if using CSP.
The SDK reports uncaught error categories and line numbers, including
unhandled rejections. It omits messages and stacks. Reports are untrusted,
limited to one per second per app, and appear on the next five-second
refresh. Origin checks do not authenticate reports. Use the public
listener only with appropriate request limits and privacy disclosures.

## Optional integrations

Set secrets in the server environment only. Keep them out of Git and Pages.

* Set OPENAI_API_KEY and optionally TOWER_MODEL for AI diagnosis.
  Analyze with AI sends recent checks and event metadata after confirmation.
  Treat the output as hypotheses.
* Preview GitHub fix also requires TOWER_REPO (owner/repo), TOWER_FILE
  (one reviewed, non-sensitive source path up to 40,000 characters)
  and TOWER_GITHUB_TOKEN with repository contents and pull request write
  permissions. This single target applies to all apps. Confirm the target
  matches the incident. The entire selected file goes to OpenAI.
  Review the proposed diff before approving a draft PR. Only the latest
  preview remains valid for ten minutes. Branch creation may trigger CI.
  Test edits before merging. No automatic merge or deployment occurs.
* For WhatsApp Cloud API, set WA_TOKEN, WA_PHONE_ID, WA_TO (consenting
  recipient with country code), WA_TEMPLATE (approved template with
  two body parameters for app name and state) and optionally WA_LANG
  (default en_US). Enabling this sends alerts on health state changes,
  including initial failures and recovery. Check server logs for
  delivery request failures. There is no retry queue.


## GitHub Pages monitoring tools

The GitHub Pages browser dashboard adds these controls. Python server mode
continues to use the existing one-minute server checks and SQLite history.

- **Rules** sets each app's interval (15–3600 seconds after a completed
  check) and slow limit (100–10000 ms). The request timeout is 10 seconds.
- **Alerts** lets you enable notifications and an optional per-tab sound.
  Emergency mode highlights HTTP failures. Each incident starts on a slow
  or failed response and closes on the next healthy check. Unreadable
  responses cannot confirm recovery. Elapsed time may include unobserved gaps.
- **Incidents** retains the latest 100 incidents per app. Replay uses the
  last 60 checks. Your browser stores definitions, history and daily totals
  locally. Removing an app or clearing site data deletes its history.
- **Uptime analytics** shows successful HTTP responses divided by verified
  checks over 1, 7 or 30 UTC calendar days including today. Slow responses
  count as successful. Unreadable checks and gaps are excluded. This is
  sampled availability, not a continuous measurement of downtime.
- **Application Doctor** combines the latest result, recent health score and
  selected period's statistics to recommend next steps. **Download PDF**
  exports one A4 sheet per app including the five latest incidents.
- **Install app** offers installation on supported browsers over HTTPS.
  After initial caching, the offline dashboard displays saved data. Browser
  or OS suspension can delay checks. Closing the app stops checks and alerts.

For an optional browser test, install Python Playwright and Chromium, then
run `python tests/browser.py`. It serves a local copy with the Pages code
path enabled, simulates responses and captures notification requests.

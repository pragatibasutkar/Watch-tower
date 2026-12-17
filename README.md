# Watch Tower

Run `python server.py` with Python 3.10+ and curl installed. Open
`http://127.0.0.1:8000` locally. Run tests with `python -m unittest -v`.

Select **Connect app** and provide a name and a public HTTPS health URL
you have permission to monitor. Use a safe GET endpoint on port 443 without
credentials, query parameters or redirects. For mobile or desktop apps,
monitor their backend. Sample rows disappear when you add your first app.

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

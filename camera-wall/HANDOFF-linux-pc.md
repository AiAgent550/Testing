# Handoff: 4-camera wall (for the Claude chat on the Linux PC)

## Goal
The user works in the garage and needs to watch their kids on the home cameras.
The Ease Life app freezes and shows ads. Replace it with an ad-free 2×2 camera wall
that runs on the home network and stays up.

## What exists already
- **Server:** `mini07` at `192.168.0.67`, on the home LAN. SSH user `tibiamichal-x3`.
  Your chat set this up earlier, so use the access you already have.
- **Deployed (reported, not verified by me):**
  - go2rtc at `http://192.168.0.67:1984`
  - camera wall page at `http://192.168.0.67:8099`
- **Cameras:** Ease Life Wi-Fi cameras. Not yet confirmed whether they offer RTSP or ONVIF.
- **Code:** a cloud chat wrote the viewer. It's in GitHub repo `aiagent550/testing`,
  branch `claude/epic-pascal-mohf2w`, folder `camera-wall/`. Full copies of the two
  key files are at the bottom of this document, in case you can't reach the repo.

## Tasks, in order
1. **Check it's up:** `curl -sI http://192.168.0.67:1984` and `curl -sI http://192.168.0.67:8099`.
   If either fails, check the go2rtc process/service and the web server on mini07.
2. **Find the cameras:** list devices on the LAN (`ip neigh`, or `nmap -sn 192.168.0.0/24`),
   then check which ones have the camera ports open: `nmap -p 554,8554,80,8000,8899 <ip>`.
   554 means RTSP, and 8000/8899 are often ONVIF. Only look at devices; change nothing on them or the router.
3. **Find each stream URL:** try `onvif://USER:PASS@IP` in go2rtc first (go2rtc's web UI also has
   add → ONVIF discovery). Otherwise try common RTSP paths, e.g. `/stream1`, `/live/ch00_1`,
   `/onvif1`, `/11`. Test with `ffprobe -rtsp_transport tcp "rtsp://..."`.
   The camera username and password come from the Ease Life app. Ask the user for them.
4. **Fill in `go2rtc.yaml`:** keep the names `cam1`–`cam4`. Prefer each camera's sub stream
   (lower resolution, H.264). Browsers often can't play H.265. Restart go2rtc.
5. **Set the camera names** in `CAMERAS` at the top of `index.html` (e.g. "Kids Room").
   If the page isn't opened on mini07 itself, set `SERVER` to `http://192.168.0.67:1984`.
6. **Keep it running:** run go2rtc and the page server as systemd services with
   `Restart=always`, so they come back after a reboot or crash.
7. **Confirm with the user** that all 4 feeds play on their garage screen
   (open `http://192.168.0.67:8099` there).

## Security: do these too
- **Change the sudo password on mini07.** It was pasted in plain text into another chat. Ask the
  user to run `passwd` themselves. Don't write the new one anywhere.
- **Check `~/.ssh/authorized_keys` on mini07.** A line was added for a key named
  `claude-camera-setup`. The cloud chat says it did NOT generate that key and doesn't have it.
  Find out with the user where it came from, and if nobody can account for it, delete that line.
- Keep ports 1984, 8099 and 8555 **LAN-only**. go2rtc has no login. Don't forward them on the
  router. For watching from outside the house, use Tailscale or another VPN.
- `go2rtc.yaml` holds camera passwords: `chmod 600` it and don't commit it anywhere public.

## Viewer features (so you can explain them)
Click a tile to enlarge it, click again to go back to 4. Keys 1–4 enlarge a camera, Esc goes back,
F is fullscreen, and R reconnects all feeds. Each tile has a ↻ Reload button. Feeds reconnect
on their own every 30 min (`AUTO_RELOAD_MINUTES`). The page keeps the screen awake where the
browser allows it. Video goes over WebRTC (port 8555), falling back to MSE/HLS/MJPEG.

## Troubleshooting
- **Black tile:** open go2rtc's web UI at :1984, click the stream and read the error.
  It's usually a wrong path or password.
- **Plays in VLC/ffprobe but not in the browser:** H.265. Switch to the sub stream or H.264.
- **High delay or MSE only:** UDP/TCP 8555 is blocked. Open it in the mini's firewall (LAN only).
- **Choppy with 4 feeds:** use the sub streams.

---

## File: `go2rtc.yaml` (template)
```yaml
# go2rtc config for the camera wall.
# Replace each line under "streams:" with your camera's address.
# Keep the names cam1..cam4 - the viewer page looks for those names.
#
# Common formats (pick the one that works for your camera):
#   rtsp://USER:PASSWORD@192.168.1.50:554/stream1
#   rtsp://USER:PASSWORD@192.168.1.50:554/live/ch00_1
#   onvif://USER:PASSWORD@192.168.1.50      <- go2rtc finds the video address by itself
#
# Not sure? Start go2rtc, open http://localhost:1984 and click "add" -> "ONVIF"
# to scan your network for cameras.

api:
  listen: ":1984"

streams:
  cam1: rtsp://admin:password@192.168.1.101:554/stream1
  cam2: rtsp://admin:password@192.168.1.102:554/stream1
  cam3: rtsp://admin:password@192.168.1.103:554/stream1
  cam4: rtsp://admin:password@192.168.1.104:554/stream1
```

## File: `index.html`
```html
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Camera Wall</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: #000; color: #eee;
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif; overflow: hidden; }
  #grid { display: grid; gap: 4px; height: 100vh; padding: 4px;
    grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; }
  #grid.single { grid-template-columns: 1fr; grid-template-rows: 1fr; }
  #grid.single .tile:not(.big) { display: none; }
  .tile { position: relative; background: #111; border-radius: 6px; overflow: hidden; }
  .tile iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
  /* Clear layer on top of the video so taps reach us, not the player. */
  .tap { position: absolute; inset: 0; cursor: zoom-in; }
  .big .tap { cursor: zoom-out; }
  .bar { position: absolute; left: 0; right: 0; bottom: 0; display: flex; align-items: center;
    gap: 10px; padding: 6px 10px; background: linear-gradient(#0000, #000a);
    font-size: 15px; font-weight: 600; pointer-events: none; }
  .bar .name { text-shadow: 0 1px 2px #000; }
  .bar button { pointer-events: auto; background: #0008; color: #fff; border: 1px solid #fff4;
    border-radius: 4px; padding: 3px 9px; font-size: 13px; cursor: pointer; }
  .bar button:hover { background: #fff3; }
  #clock { position: fixed; right: 14px; bottom: 12px; font-size: 13px; color: #fff9;
    text-shadow: 0 1px 2px #000; pointer-events: none; }
</style>
</head>
<body>
<div id="grid"></div>
<div id="clock"></div>

<script>
/* ===================== SETTINGS — edit these ===================== */

// Address of the computer running go2rtc. "localhost" if it's this computer.
// To watch from a tablet/phone on the same Wi-Fi, use that computer's IP,
// e.g. "http://192.168.1.20:1984" (or open this page with ?server=... ).
const SERVER = new URLSearchParams(location.search).get("server") || "http://localhost:1984";

// One entry per tile. "stream" must match a name in go2rtc.yaml.
const CAMERAS = [
  { name: "Living Room", stream: "cam1" },
  { name: "Kitchen",     stream: "cam2" },
  { name: "Playroom",    stream: "cam3" },
  { name: "Backyard",    stream: "cam4" },
];

// Reload every feed this often as a safety net against a stuck picture.
const AUTO_RELOAD_MINUTES = 30;

/* ================================================================= */

const grid = document.getElementById("grid");

function streamUrl(stream) {
  // go2rtc's built-in player: tries WebRTC (lowest delay), then falls back.
  return `${SERVER}/stream.html?src=${encodeURIComponent(stream)}&mode=webrtc,mse,hls,mjpeg`;
}

function reload(tile) {
  const frame = tile.querySelector("iframe");
  frame.src = "about:blank";
  setTimeout(() => { frame.src = streamUrl(tile.dataset.stream); }, 200);
}

function toggleBig(tile) {
  const isBig = tile.classList.toggle("big");
  grid.querySelectorAll(".tile").forEach(t => { if (t !== tile) t.classList.remove("big"); });
  grid.classList.toggle("single", isBig);
}

CAMERAS.forEach(cam => {
  const tile = document.createElement("div");
  tile.className = "tile";
  tile.dataset.stream = cam.stream;
  tile.innerHTML = `
    <iframe allow="autoplay; fullscreen" title=""></iframe>
    <div class="tap" title="Click to enlarge / shrink"></div>
    <div class="bar"><span class="name"></span><button type="button">↻ Reload</button></div>`;
  tile.querySelector(".name").textContent = cam.name;
  tile.querySelector("iframe").title = cam.name;
  tile.querySelector("iframe").src = streamUrl(cam.stream);
  tile.querySelector(".tap").addEventListener("click", () => toggleBig(tile));
  tile.querySelector("button").addEventListener("click", e => { e.stopPropagation(); reload(tile); });
  grid.appendChild(tile);
});

// Keyboard: 1-4 enlarges that camera, Esc goes back to the grid, R reloads all.
document.addEventListener("keydown", e => {
  const tiles = [...grid.querySelectorAll(".tile")];
  const n = parseInt(e.key, 10);
  if (n >= 1 && n <= tiles.length) toggleBig(tiles[n - 1]);
  else if (e.key === "Escape") { tiles.forEach(t => t.classList.remove("big")); grid.classList.remove("single"); }
  else if (e.key.toLowerCase() === "r") tiles.forEach(reload);
  else if (e.key.toLowerCase() === "f") document.documentElement.requestFullscreen?.();
});

if (AUTO_RELOAD_MINUTES > 0) {
  setInterval(() => grid.querySelectorAll(".tile").forEach(reload), AUTO_RELOAD_MINUTES * 60000);
}

// Keep the screen awake where the browser allows it (handy on a tablet).
async function keepAwake() { try { await navigator.wakeLock?.request("screen"); } catch (_) {} }
keepAwake();
document.addEventListener("visibilitychange", () => { if (!document.hidden) keepAwake(); });

const clock = document.getElementById("clock");
setInterval(() => { clock.textContent = new Date().toLocaleTimeString(); }, 1000);
</script>
</body>
</html>
```

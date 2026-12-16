# Camera Wall — 4 home cameras on one screen, no ads

A simple page that shows 4 cameras in a 2×2 grid. It talks to your cameras
directly over your home Wi-Fi through a small free program called
**go2rtc**, so there's no cloud app, no ads, and the delay is usually under a second.

```
 cameras ──(home Wi-Fi)──> go2rtc on a PC/Mac ──> index.html (browser, TV, tablet)
```

## What you need

- A computer that stays on at home (Windows, Mac, Linux, or a Raspberry Pi).
- Your cameras must offer **RTSP** or **ONVIF**. Most cheap Wi-Fi cameras do, but some
  are cloud-only. Check step 2 before anything else.

## 1. Download go2rtc

Go to https://github.com/AlexxIT/go2rtc/releases/latest and download the file for your computer:

| Computer | File |
|---|---|
| Windows | `go2rtc_win64.zip` (unzip it, you get `go2rtc.exe`) |
| Mac (M1/M2/M3…) | `go2rtc_mac_arm64.zip` |
| Mac (Intel) | `go2rtc_mac_amd64.zip` |
| Linux / Raspberry Pi | `go2rtc_linux_amd64` / `go2rtc_linux_arm64` |

Put it in this `camera-wall` folder, next to `go2rtc.yaml`.

## 2. Find each camera's address

1. **Give each camera a fixed IP** in your router's settings ("DHCP reservation"),
   so the address doesn't change after a reboot. The router's device list also shows
   the camera's current IP.
2. **Look for RTSP / ONVIF** in the Ease Life app: open a camera → settings (gear icon)
   → look for "RTSP", "ONVIF", "NVR" or "Third-party access". Turn it on and note the
   username/password it shows. If you can't find it, search the camera's model number
   plus "RTSP URL".
3. **Or let go2rtc scan for you:** double-click the start script (step 4), open
   http://localhost:1984 , click **add**, then **ONVIF**. Cameras that support it are listed
   with their addresses.
4. Test an address in **VLC** (Media → Open Network Stream). If VLC plays it, the camera wall will too.

## 3. Put the addresses in `go2rtc.yaml`

Open `go2rtc.yaml` in Notepad/TextEdit and replace the 4 example lines:

```yaml
streams:
  cam1: rtsp://admin:YOURPASSWORD@192.168.1.101:554/stream1
  cam2: onvif://admin:YOURPASSWORD@192.168.1.102
  ...
```

Then open `index.html` in a text editor and change the camera **names** at the top
(e.g. "Kids Room") if you like.

## 4. Start it

- **Windows:** double-click `start-windows.bat`
- **Mac/Linux:** run `./start-mac-linux.sh` in Terminal

The grid opens in your browser.

## Using the wall

| Do this | Result |
|---|---|
| Click/tap a camera | Fills the screen; click again to go back to 4 |
| Keys **1–4** | Enlarge that camera · **Esc** back to grid |
| **F** | Full screen |
| **R** or a tile's ↻ button | Reconnect (all / one camera) |

Feeds also reconnect automatically every 30 minutes (change `AUTO_RELOAD_MINUTES` in `index.html`).

## Watching on a tablet, phone, or TV in the garage

1. Find the IP of the computer running go2rtc (e.g. `192.168.1.20`).
2. Copy `index.html` to the tablet, or put it on the computer and open it there, using:
   `index.html?server=http://192.168.1.20:1984`
   — or just edit the `SERVER` line in `index.html`.
3. The computer's firewall must allow port **1984** (and **8555** for the lowest-delay
   video). Windows asks the first time you run go2rtc. Click **Allow**.

## Safety notes

- `go2rtc.yaml` holds your camera passwords. Don't share it or post it online.
- Keep this on your home network. Don't forward port 1984 on your router: go2rtc has no login
  by default. If you want to watch from outside the house, use a VPN like Tailscale instead.

## Troubleshooting

- **Black tile:** open http://localhost:1984 and click that stream to see the error.
  Usually the address or password is wrong.
- **Works in VLC but not here:** some cameras send H.265 video, which some browsers can't show.
  Use the camera's "sub stream" (often `.../stream2` or `.../ch00_1`), or change the
  camera's codec to H.264 in its settings.
- **Choppy with 4 cameras:** use each camera's lower-quality sub stream. It looks fine at this size.

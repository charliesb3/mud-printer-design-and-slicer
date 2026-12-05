# Tablet app (Android) — the printer controller on the Galaxy Tab Active3

The app runs the same controller as the Pi (`../pi-interface/`) inside the
tablet and shows its web page full screen. The Mac or a laptop on the same
Wi-Fi opens `http://<tablet address>:8000` and gets the same page; every
screen is a client of the one controller on the tablet, so a change on one
shows on all of them.

The controller reaches the ESP32 (FluidNC) over Wi-Fi. Status: PROPOSED, not
yet run against the real ESP32.

## Install (first time)

1. On the tablet, open Chrome and go to
   https://github.com/charliesb3/mud-printer-design-and-slicer/releases/tag/tablet-latest
2. Tap **MudPrinter.apk**. Chrome warns that the file can be harmful: tap
   **Download anyway**.
3. Open the download (pull down the notification, or Files > Downloads) and
   tap it. Android asks to allow installs from Chrome: tap **Settings**, turn
   on **Allow from this source**, go back, tap **Install**.
4. Play Protect may say it doesn't recognise the developer: tap
   **More details > Install anyway**. (The app is built from this repository
   by GitHub; it isn't on the Play Store.)
5. Open **Mud Printer**. Allow notifications if asked (the "controller
   running" notice keeps it alive in the background).
6. It asks for the ESP32 address:
   - tablet on the ESP32's own **FluidNC** Wi-Fi: `192.168.0.1`
   - tablet and ESP32 both on Dirtworks: the address FluidNC reports there
7. The top bar shows the address for the Mac, e.g. `http://192.168.1.50:8000`.
   Type that into the Mac's browser.

## Opening it on a Mac

Double-click `Open Mud Printer (Tablet).command` (in `~/projects` on the
iMac; for another Mac, copy it from `tablet-app/mac/` into its projects
folder). It finds the tablet on the current Wi-Fi, remembers the address, and
opens the controller in a Chrome app window. The app must be open on the
tablet.

## Networks (the machine is off-grid)

Normally there is no shop Wi-Fi. Two ways, both supported:
- **Tablet hotspot (preferred):** turn on the Galaxy Tab's Mobile Hotspot and
  join the ESP32 to it (ESP32 panel > Join). The Mac joins the hotspot too.
  Everyone gets internet over the tablet's 4G, so updates still work.
- **ESP32's own network:** if the ESP32 can't find the Wi-Fi it was told to
  join, it falls back to its own `FluidNC` network (192.168.0.1). The tablet
  joins that; Android keeps using 4G for the internet.
Use **Find ESP32** after any network change.

## Updating the ESP32 (no cable)

On the page's **ESP32 controller** panel: **Update ESP32 settings** (config
changes, seconds) or **Update ESP32 firmware** (about a minute). Both take the
newest build from GitHub and are refused while a job runs or the machine moves.

## Updating

Same steps 1–3 at the same link: it installs over the old app and keeps its
settings, jobs and Z calibration, as long as the signing key is unchanged
(see `.github/workflows/tablet-apk.yml`; without the repository secrets the
key lives in the Actions cache and resets after 7 days with no build, and
then the old app must be uninstalled first).

## Build

GitHub Actions workflow "Tablet APK" builds on every push that touches
`tablet-app/` or `pi-interface/app/`. Chaquopy embeds Python 3.12 with
FastAPI 0.99 + pydantic 1 (pure Python; pydantic 2 has no Android build). The
controller's test suite passes on those versions too.

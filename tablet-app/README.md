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

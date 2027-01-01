# Walkitecture for PICO (Android APK)

An installable PICO OS 6 app, built with the **PICO Spatial SDK 6.3** (Kotlin, SpatialUI), that hosts the
Walkitecture web app.

![The app in the PICO Emulator, version 1.2](docs/screenshot-panel.png)

## What it does

- Opens a **SpatialUI panel** (a planar `WindowContainer`) with a toolbar (Back, Play, My plans, Sample office, Reload,
  Walk in VR / MR) above the Walkitecture web app in a WebView. It starts on the sample office, which needs no
  login, so the 3D walkthrough is visible right away.
- **Play** has story, creative and demo mode, also without a login. **My plans** has your uploads: the page's file input
  opens the system file picker.
- **Walk in VR / MR** hands the current page to **PICO Browser**, because Android's WebView has no WebXR. There
  the site's own **Enter VR** and **Enter MR** buttons start the life-size walkthrough (controllers as described
  in the main README).
- **A plan you are drawing comes along.** The panel and PICO Browser each keep their own data, so the plan travels in the
  address. Undo in PICO Browser goes back to the plan that was there. Money and lives stay where they were earned, and
  your own uploads need a login in PICO Browser too.

![Enter VR after the hand-off, version 1.2](docs/screenshot-vr-session.png)

The pictures are from the PICO Emulator and show the site as it looked in version 1.2.

## Get the APK

The latest version, 1.3, is under [Releases](../../../releases/latest).

GitHub also builds one for every pull request that changes the app or the site: open the pull request's **PICO APK** check, then
**Summary**, and download **walkitecture-pico-apk** (you have to be signed in to GitHub). That APK carries the site as it is
in the pull request.

Every build is signed with another key. If `adb install -r` says `INSTALL_FAILED_UPDATE_INCOMPATIBLE`, run
`adb uninstall com.walkitecture.pico` first. That also deletes what you drew and earned in the panel.

## Where the web app comes from

Without any option, the panel loads the deployed site, **https://walkitecture.severyn.xyz**, over HTTPS: WebXR needs a secure
origin, and uploads and the AI features need the backend. The site must be the current `main` build for the app to show what
is described here.

To pack the current frontend into the APK instead, as GitHub does, build it first and point Gradle at it:

```bash
(cd frontend && npm ci && npm run build)
cd pico-app && ./gradlew assembleDebug -PbundledWeb=../frontend/dist
```

The app then serves that build on `http://localhost:8377` to its panel and to PICO Browser
(`web/BundledSiteServer.kt`), and passes `/api` calls on to the deployed backend.

For a local dev server:

```bash
cd frontend && npx vite --host 127.0.0.1 --port 5173
adb reverse tcp:5173 tcp:5173
cd pico-app && ./gradlew assembleDebug -PwalkitectureUrl=http://localhost:5173
```

Plain HTTP is allowed only for `localhost` and `127.0.0.1` (`res/xml/network_security_config.xml`).

## Build, install, run

Needs the Android SDK (35) and a JDK 17+; `pico-cli setup` installs both (`pico-cli doctor` shows the JDK path to
use as `JAVA_HOME`).

```bash
cd pico-app
./gradlew assembleDebug                 # app/build/outputs/apk/debug/app-debug.apk
pico-cli emulator start --avd Walkitecture_Test   # or plug in a PICO headset in developer mode
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n com.walkitecture.pico/.platform.LaunchActivity
./gradlew connectedDebugAndroidTest     # launch / liveness tests on the emulator or headset
```

## Key files

| File | What it is |
| --- | --- |
| `app/src/main/java/com/walkitecture/pico/Main.kt` | Declares the single window, wrapped in `PicoTheme`. |
| `.../content/HomePage.kt` | The SpatialUI toolbar and the web view. |
| `.../web/WalkitectureWebView.kt` | WebView settings, in-site navigation, file uploads. |
| `.../web/PicoBrowser.kt` | Opens a URL in PICO Browser (falls back to any browser). |
| `.../web/FilePickerActivity.kt` | Invisible activity behind the page's file input. |
| `.../web/SiteLinks.kt` | Site URL (from the `walkitectureUrl` Gradle property), its pages, and the address for PICO Browser. |
| `.../web/BundledSiteServer.kt` | Serves the site that is packed into the APK. |
| `app/src/main/AndroidManifest.xml` | Window size (1280×800 dp), permissions, PICO Browser visibility. |

## Notes for later work

- All native UI is SpatialUI with `PicoTheme`; do not add Material / Material3.
- The app was scaffolded with `pico-cli project create --template planar`. The template's 3D launcher icon is still
  the default one; `pico-cli project icon create` can replace it.
- Next steps that would make it more native: a volumetric window that shows the building as a 3D model next to the
  panel (from the backend's scene JSON), or a `Stage` for an immersive walk without leaving the app.

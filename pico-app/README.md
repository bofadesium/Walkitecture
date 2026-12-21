# Walkitecture for PICO (Android APK)

An installable PICO OS 6 app, built with the **PICO Spatial SDK 6.3** (Kotlin, SpatialUI), that hosts the
Walkitecture web app.

![The app in the PICO Emulator](docs/screenshot-panel.png)

## What it does

- Opens a **SpatialUI panel** (a planar `WindowContainer`) with a toolbar (Back, My plans, Sample office, Reload,
  Walk in VR / MR) above the Walkitecture web app in a WebView. It starts on the sample office, which needs no
  login, so the 3D walkthrough is visible right away.
- **Upload a floor plan** from the panel: the page's file input opens the system file picker.
- **Walk in VR / MR** hands the current page to **PICO Browser**, because Android's WebView has no WebXR. There
  the site's own **Enter VR** and **Enter MR** buttons start the life-size walkthrough (controllers as described
  in the main README).

![Enter VR after the hand-off](docs/screenshot-vr-session.png)

## Where the web app comes from

The panel loads the deployed site, **https://walkitecture.severyn.xyz**, over HTTPS. WebXR needs a secure origin, and
uploads and the AI features need the backend, so the site is not bundled into the APK by default. The site must be the current
`main` build for Enter VR / Enter MR to show in PICO Browser.

To pack the current frontend into the APK instead, build it first and point Gradle at it:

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
| `.../web/SiteLinks.kt` | Site URL (from the `walkitectureUrl` Gradle property) and the start page. |
| `app/src/main/AndroidManifest.xml` | Window size (1280×800 dp), permissions, PICO Browser visibility. |

## Notes for later work

- All native UI is SpatialUI with `PicoTheme`; do not add Material / Material3.
- The app was scaffolded with `pico-cli project create --template planar`. The template's 3D launcher icon is still
  the default one; `pico-cli project icon create` can replace it.
- Next steps that would make it more native: a volumetric window that shows the building as a 3D model next to the
  panel (from the backend's scene JSON), or a `Stage` for an immersive walk without leaving the app.

# Trip Log

A web app (PWA) for iPhone that records business and private car trips. You don't need a developer account, the App Store or a Mac.

## What it records
For each trip: type (business/private), start and end town (from GPS), start and end time, distance in km or miles, and start and end odometer readings.
Export: **Trips → Export CSV** opens the iOS share sheet (Save to Files, Mail, AirDrop…).
All data stays on the phone, in the app's own storage.

## Hosting (required once)
Geolocation only works over HTTPS, so these files must be served from an HTTPS host. Any free static host works, for example GitHub Pages:
1. Put these files in a GitHub repository.
2. Settings → Pages → Deploy from branch → `main` / root.
3. Open the `https://<user>.github.io/<repo>/` address on the iPhone.

## Install on iPhone
Live address: https://skurkowaniec.github.io/ios-trip-tracking-app/. You can also scan `install-qr.png` with the iPhone camera.

1. Open the address in **Safari**.
2. Tap **Share → Add to Home Screen**.
3. Open **Trip Log** from the Home Screen and complete Register → Confirm → Setup.

## Using it
- Keep the app open on screen while driving, for example in a phone mount. It keeps the screen awake (iOS 18.4 or later in a Home Screen app). On older iOS, set Auto-Lock to Never.
- If you switch apps during a trip, GPS pauses. On return, the missed stretch is counted as a straight line and the trip notes record a GPS gap.
- Town names come from OpenStreetMap Nominatim, with BigDataCloud as a fallback. Trips recorded without signal get their town names filled in once you're back online.
- If the odometer reading drifts from the car's, correct it in Settings.

## Updating
After changing files, bump `VERSION` in `sw.js` so phones fetch the new version.

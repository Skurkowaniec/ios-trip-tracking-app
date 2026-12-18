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
- **Using Waze or another app during a trip:** iOS pauses Trip Log while it's in the background, so it records no GPS then. When you open Trip Log again (for example, to tap Stop at your destination), it looks up the driving distance between its last GPS point and where you are now, and adds that to the trip. This assumes you took a normal route. To capture a detour or an extra stop, open Trip Log briefly there so it records a point.
  - Without signal at that moment, the stretch counts as a straight line for now. It's corrected to the road distance, and the odometer and Google sheet are updated, once you're back online.
  - Trips with such gaps are noted as "road distance estimated" in the trip details and the CSV.
  - Road distances come from the free OpenStreetMap routing service (OSRM). Only the two GPS points of each gap are sent to it.
- Town names come from OpenStreetMap Nominatim, with BigDataCloud as a fallback. Trips recorded without signal get their town names filled in once you're back online.
- If the odometer reading drifts from the car's, correct it in Settings.

## Daily email report (optional)
Each night just after midnight (between about 00:00 and 00:30), the previous day's trips are emailed as a CSV attachment to the email address registered in the app. Days without trips send nothing. A free Google Apps Script in your own Google account does this: it keeps your trips in a Google Sheet in your Drive and sends the email from your Gmail.

**Setup (once, on a computer):**
1. Go to https://script.google.com and click **New project**. Name it `Trip Log`.
2. Delete the sample code, then paste in all of [`google-apps-script/Code.gs`](google-apps-script/Code.gs). Click **Save**.
3. Open **Project Settings** (gear icon). Check that **Time zone** is your own time zone.
4. Back in the **Editor**, choose `setup` in the function drop-down and click **Run**. Approve the permissions Google asks for. If Google says the app isn't verified, click **Advanced → Go to Trip Log**. This is your own script. Setup creates the "Trip Log" sheet and the nightly schedule.
5. Click **Deploy → New deployment**, choose type **Web app**, and set:
   - **Execute as:** Me
   - **Who has access:** Anyone
   
   Click **Deploy** and copy the **Web app URL** (it ends in `/exec`).
6. In the app, open **Settings**, paste the URL into **Google script address**, tap **Test connection**, then **Save**.

**How it behaves:**
- Each trip is sent to your sheet when you tap Stop. Without a signal, trips wait on the phone and are sent when you're back online.
- A trip that only reaches the sheet after its day's email has gone out is included in the next night's email.
- Changing a trip's type or deleting it in the app updates the sheet too.
- When you first turn it on, only today's trips are sent. Earlier trips stay on the phone, where you can still export them as a CSV.
- To test the email immediately, run `sendTestReport` in the script editor. It emails every trip in the sheet, or a short "setup works" email if there are none yet. If nothing arrives, open **Executions** in the script editor to see the message it logged.
- If you edit `Code.gs` later, use **Deploy → Manage deployments → Edit → Version: New version** so the app's URL stays the same.

## Updating
After changing files, bump `VERSION` in `sw.js` so phones fetch the new version.

# Pure Vegi phone app (Android + iPhone)

The app opens the Pure Vegi website inside a native shell and adds push notifications
(order accepted, cooking, ready, on its way, review prompt), opens the right order when a
notification is tapped, handles the Android back button, and sends phone / maps / review
links to the phone's own apps. Card payments stay inside the app (Stripe).

Drivers and kitchen staff don't need a store app: they open the staff web app on their phone
and use the browser's **Add to Home screen** (it installs like an app).

## Try it on your phone (no store needed)

1. Install **Expo Go** from the Play Store or App Store.
2. In the Codespace: open the **Ports** tab, right-click port **5173** → *Port visibility* → **Public**
   (the phone can't log in to GitHub), and copy its address.
3. In the Codespace terminal:
   ```bash
   cd app
   npm install
   npm run setup          # installs the versions that match this Expo SDK
   PV_SITE_URL=https://<your-codespace>-5173.app.github.dev npm run tunnel
   ```
4. Scan the QR code with the camera (iPhone) or Expo Go (Android).

Push notifications don't work inside Expo Go on Android; test them with a preview build (below).

## Going live in the stores

The app shows the live website (https://purevegi.store), so the website must be live first.
App ID on both stores: `store.purevegi.app` (it can never change after the first upload).

### Accounts (one-time, in the restaurant's name)
- **Apple Developer Program**: $99 a year. As a business it needs a D-U-N-S number (free, from Dun & Bradstreet; can take a couple of weeks).
- **Google Play Console**: $25 once. Register as an **organisation** (also needs the D-U-N-S number):
  new *personal* accounts must first run a closed test with at least 12 testers for 14 days before going public.
- **Expo** (free): builds the app in the cloud, so no Mac is needed for the iPhone version.

### Build and send to the stores
```bash
cd app
npm install && npm run setup
npm install -g eas-cli
eas login
eas init                                   # links the project (fills extra.eas.projectId)
eas build -p android --profile production  # Play Store file (.aab)
eas build -p ios --profile production      # App Store build (EAS makes the certificates)
eas submit -p android                      # needs a Play service-account key (EAS explains)
eas submit -p ios
```
Push notifications: `eas credentials` sets up Apple (APNs) and Google (FCM) keys; the server needs nothing more.

### Store listings
- Privacy policy URL: https://purevegi.store/privacy (both stores)
- Account deletion: in the app under My account > Delete my account (Apple and Google require this);
  Google also asks for a web link: https://purevegi.store/account
- Apple privacy labels / Google data safety: name, email, phone, address, purchase history (to provide the service),
  no tracking, no ads. Card payments are handled by Stripe.
- Physical goods (food) are paid with Stripe, not in-app purchase: both stores allow this.
- Screenshots: phone screenshots of the menu, basket, order tracking and table ordering.

## Build for the stores (EAS)

One-time:
```bash
npm install -g eas-cli
eas login                 # free Expo account
eas init                  # fills extra.eas.projectId in app.json
```
Set the live website address in `app.json` → `extra.siteUrl` once the domain is live.

- **Android test APK**: `eas build -p android --profile preview` → install the APK on any Android phone.
- **Play Store**: `eas build -p android --profile production`, then `eas submit -p android`
  (needs the Google Play developer account, registered as an organisation).
- **App Store**: `eas build -p ios --profile production`, then `eas submit -p ios`
  (needs the Apple Developer Program; EAS creates the certificates).

## Before submitting

- **Icon**: the current icon is upscaled from a small logo and looks soft. Replace `assets/icon.png`
  (1024×1024), `assets/adaptive-icon.png` and `assets/splash-icon.png` with a high-resolution logo.
- **Apple review**: Apple rejects apps that are "just a website" (guideline 4.2). Push notifications
  and order tracking help; if it's rejected, the next step is native screens for tracking/basket.
- Store listings need screenshots, a privacy policy URL and the data-safety / privacy forms.

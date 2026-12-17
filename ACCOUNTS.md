# Enable Google accounts for Watch Tower

The GitHub Pages dashboard supports an optional Firebase project. The Python
server remains a separate private, single-user service. Do not expose it publicly.

1. Create a dedicated project in [Firebase Console](https://console.firebase.google.com/)
   and register a Web app. Use a Google account only you control as project
   owner. Enable two-step verification and limit project IAM access.
2. In Authentication → Sign-in method, enable Google and select a support
   email. Under Settings → Authorized domains, add
   `pragatibasutkar.github.io` (without a path). For public use, check that
   your Google OAuth audience allows external Google accounts.
3. Create a Cloud Firestore database in production mode. In Firestore →
   Rules, replace the rules in this **dedicated** database with
   [firestore.rules](firestore.rules) and publish them before enabling sign-in.
   Do not leave any broad access rules in place.
4. In Project settings → Your apps, copy the public Firebase Web app
   config into [firebase-config.js](firebase-config.js), replacing only
   `null`. Use the Firebase-generated apiKey, authDomain, projectId and appId.
   Never use a service account, OAuth client secret or private key.
   Publish the changed file to main.
5. Sign in with your own Google account. Go to Firebase Authentication →
   Users, find your verified email and copy its exact **User UID**.
   In Firestore → Data, create collection `private`, document ID `owner`,
   with one **string** field `uid` containing that UID.
   Refresh the dashboard. **Owner admin** can publish or clear a notice
   for signed-in users. Nobody has that permission until this step.
   Changing or deleting the document revokes the previous owner's write access.
6. In a different browser profile sign in with another Google account.
   Confirm it has an empty workspace, sees published notices after reload
   and cannot open the owner panel. Confirm signed-in apps return after logout
   and login. Rules isolate each user's data even from the dashboard owner.
   Firebase project administrators retain infrastructure-level access.

## Storage and access

Guest mode retains existing local data on the device. Only on a trusted device,
use Account settings → Copy guest apps to import the user's own guest history.
The guest copy remains available when signed out. Remove guest entries separately
if necessary after verifying the account copy. URLs must never contain secrets.

Google sessions are scoped to the browser tab. Signed-in data is stored in a
private Firestore document under the Google user's Firebase UID. The browser
keeps a working copy in memory. Saved apps, check history, rules, daily totals,
incidents, theme and alert preferences return with the same UID. Existing
retention limits still apply. Local sound and browser permissions are device
specific. An internet connection is needed for login and cloud saves.
Wait for **Saved to account** before closing the tab. If a different session
saves first, reload to use its changes. Unsynced changes are lost on reload.
Use one active monitoring tab per account. Each cloud sync uses Firestore reads
and writes. Watch your project quotas.

GitHub Pages projects under one hostname share a browser origin. Use a
dedicated trusted domain if other projects on that hostname are untrusted.

## Tests

Run `python tests/accounts.py` with Playwright and Chromium for the simulated
two-user workflow. For actual rules checks, use Node 22 and Java 21 with
the Firebase CLI, Firebase JS SDK and rules unit testing package installed.
Run in a disposable checkout from the repository root.

```sh
npm install --no-save --package-lock=false firebase@11.10.0 @firebase/rules-unit-testing@4.0.1 firebase-tools@14.12.0
npx firebase emulators:exec --only firestore --project demo-watch-tower "node tests/firestore.mjs"
```

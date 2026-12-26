# Releasing

How to put a version in other people's hands. For whoever owns the repo.

## Once: register with Apple

Optional, $99 a year. Without it the app works, but everyone has to allow it in
System Settings the first time ([Install](INSTALL.md)). With it, it just opens.

1. Join the [Apple Developer Program](https://developer.apple.com/programs/).
2. In Xcode: **Settings → Accounts → Manage Certificates → + → Developer ID
   Application**. This must show one:
   ```bash
   security find-identity -v -p codesigning | grep "Developer ID Application"
   ```
3. Make an app-specific password at [account.apple.com](https://account.apple.com),
   then save it to your keychain under a name. It asks for the password; don't
   put it in a file:
   ```bash
   xcrun notarytool store-credentials ssf-notary --apple-id you@example.com --team-id YOURTEAMID
   ```

## Every version

1. Raise `version` in `package.json`. The app and the file name follow it.
2. Check Node: if a newer 24.x fixes security problems
   ([list](https://nodejs.org/en/blog/vulnerability)), change `NODE_VERSION`
   and both checksums in `mac/build-app.sh`.
3. Test:
   ```bash
   npm test
   ```
   ```bash
   npm run check:docs
   ```
4. Build the download. With the certificate:
   ```bash
   SSF_SIGN_ID="Developer ID Application: Your Name (TEAMID)" SSF_NOTARY_PROFILE=ssf-notary ./mac/build-app.sh --dmg
   ```
   Without it:
   ```bash
   ./mac/build-app.sh --dmg
   ```
5. Open the `.dmg` from `mac/build/` and use it as a new person would.
   Signed, this should say *accepted*:
   ```bash
   spctl -a -vv -t open --context context:primary-signature mac/build/Stupid-Simple-Financials-*.dmg
   ```
6. Publish both files as a draft, read it over on GitHub, then press Publish:
   ```bash
   gh release create v1.4.1 --draft --generate-notes mac/build/Stupid-Simple-Financials-1.4.1.dmg mac/build/Stupid-Simple-Financials-1.4.1.dmg.sha256
   ```

The certificate and the Apple password stay in your keychain. Nothing here
belongs in the repo or in GitHub's settings.

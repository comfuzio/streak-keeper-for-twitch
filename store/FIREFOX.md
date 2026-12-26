# Firefox: test it, then publish on Firefox Add-ons (AMO)

Package: `dist/streak-keeper-for-twitch-firefox-<version>.zip` (now 1.3.6). Rebuild both store packages any time with `node tools/build.js`.

The Firefox build is the same code as the Chrome one, with its own manifest:
- the add-on id `streak-keeper@e-arena.gr`. It's permanent: never change it after the first upload.
- Firefox 140 or newer.
- "collects no data" declared.
- no `power` permission: Firefox can't keep the computer awake for an add-on, so set the computer not to sleep yourself.

## 1. Try it in your Firefox first (5 minutes)

1. Open `about:debugging#/runtime/this-firefox`.
2. **Load Temporary Add-on…** › pick `D:\Twitch\dist\firefox\manifest.json`.
3. Click the puzzle icon in the toolbar › Streak Keeper › pin it.
4. Use **Import file** in Settings with an export from Chrome/Opera, or add a channel, then press **Start**.

A temporary add-on is removed when Firefox closes. That's normal: the store version stays.

**Sound/autoplay.** Firefox blocks videos that start with sound by default. If a farming tab never starts playing, do one of these:
- **Recommended:** on twitch.tv, click the icon left of the address bar › **Autoplay** › **Allow Audio and Video**.
- Or set Settings › Farming tab audio › **Muted** in Streak Keeper.

## 2. Publish on addons.mozilla.org

1. Sign in at https://addons.mozilla.org/developers/ with a Mozilla account. Make one if needed and turn on two-step authentication; AMO requires it to submit.
2. **Submit a New Add-on** › **On this site** (listed on AMO, updates are automatic).
3. Upload `streak-keeper-for-twitch-firefox-1.3.6.zip`. Platform: Firefox (desktop). AMO runs its automatic checks; warnings are fine, errors must be fixed (tell me what it says).
4. **"Do you need to submit source code?"** › **No**. The code isn't minified or bundled; the files are what reviewers read.
5. Describe the add-on:
   - **Name:** Streak Keeper for Twitch
   - **Add-on URL:** `streak-keeper-for-twitch` (if it's free)
   - **Summary** (max 250 characters):
     > Keeps your Twitch watch streaks alive: rotates through the channels you choose on your schedule, watches two streams at once and auto-claims Channel Points bonuses.
   - **Description:** paste the Description block from `store/LISTING.md`. In the ★ PRIVACY paragraph, write "in Firefox" instead of "in your browser", or leave it as is.
   - **Categories:** Fun, plus Social & Communication or Other.
   - **Support email:** comfuzio@comfuzio.eu; **Support website:** https://e-arena.gr
   - **License:** All Rights Reserved (matches LICENSE.txt).
   - **Privacy policy:** tick that it has one and paste the text of `store/privacy-policy.html`. It's optional when no data is collected, but it helps the review.
   - **Notes to reviewer:**
     > Plain JavaScript, no build step except tools/build.js, which only swaps the manifest and wraps background.js to use the browser.* API. To test: log in to twitch.tv, open the popup › Channels, add one or two live channels (any on twitch.tv/directory), press Start. A tab opens on the first live channel and claims the Channel Points bonus when Twitch shows it (about every 15 minutes). The only other request is a JSON list of suggested channels from e-arena.gr (data only, no code).
6. Add images on the add-on's **Edit Product Page** › **Media**:
   - **Icon:** `icons/icon128.png`.
   - **Screenshots:** the five `store/firefox/screenshot-*.png` (not the ones in `store/`: those show the keep-awake setting, which Firefox doesn't have).
7. **Submit Version**. Listed add-ons are signed automatically and published after review. Usually that's hours to a few days, and you get an email.

## 3. Later updates

Raise `"version"` in `manifest.json`, run `node tools/build.js`, then on AMO: your add-on › **Upload New Version** › pick the new `streak-keeper-for-twitch-firefox-<version>.zip`. Users get it automatically.

The Firefox store link will be `https://addons.mozilla.org/firefox/addon/streak-keeper-for-twitch/` (with the URL you chose). Add it to the promo banners and README once it's live.

# Contributing to Streak Keeper for Twitch

Thanks for helping! Bug reports, ideas and pull requests are all welcome.

Please read [LICENSE.txt](LICENSE.txt) first: the code is **source-available, not open source**. You may fork this repository to work on a change and send it back, but not publish your own copy or a renamed version.

## Reporting a problem or suggesting something

Open an [issue](../../issues/new/choose) and pick **Bug report** or **Feature request**. For bugs, these help most:
- your browser (Chrome, Opera GX, Firefox…) and the extension version (`chrome://extensions`);
- the lines from **Recent activity** in the popup around the time it went wrong;
- a screenshot of the popup's Dashboard.

Please remove anything private from screenshots.

## Working on the code

The extension is plain JavaScript (Manifest V3), with no framework and no build step.

1. Fork this repository and clone your fork.
2. Load it unpacked: `chrome://extensions` › Developer mode › **Load unpacked** › the repository folder. In Firefox, run `node tools/build.js`, then `about:debugging` › **Load Temporary Add-on** › `dist/firefox/manifest.json`.
3. After changing code, press **Reload** on the extension.
4. Run the tests: `node tests/background.test.js .` must end with `0 failed`. Add a test for any behaviour you change in `background.js`.
5. `node tools/build.js` builds the Chrome and Firefox zips into `dist/`. That folder is not committed.

Keep changes small and focused, one fix or feature per pull request. Match the style of the code around it.

Some things will not be accepted:
- code downloaded at runtime;
- tracking or analytics;
- collecting user data;
- anything that breaks the Chrome Web Store or Firefox Add-ons policies.

## Contributor terms

By submitting a contribution (code, text, images or anything else) to this repository, you agree that:

1. You wrote it, or otherwise have the right to submit it under these terms.
2. You give e-arena.gr a perpetual, worldwide, non-exclusive, royalty-free, irrevocable license to use, copy, change, publish, distribute, sublicense and relicense your contribution, as part of Streak Keeper for Twitch or otherwise.
3. Your contribution may be shipped in the store versions of the extension, which are published by e-arena.gr.
4. You will be credited in the release notes if you want to be. Say so in your pull request.

You keep the copyright on your contribution. These terms only let e-arena.gr use it.

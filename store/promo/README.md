# Streak Keeper promo kit

Store link: https://chromewebstore.google.com/detail/streak-keeper-for-twitch/kmmhgigkofcbbppbkdnflghckpbaapif

Open `preview.html` to see everything.

## 1. Paste-in block (recommended for articles and sidebars)

`embed-en.html` / `embed-gr.html`: copy the whole file into your page (WordPress: a **Custom HTML** block). Everything is inside it, the icon included, so no upload is needed. It adapts to the column width.

## 2. Image banners

Upload the PNG to your site, then link it to the store. The images are made at double resolution, so they stay sharp on phones and high-resolution screens; keep the `width`/`height` below.

| File | Where |
|---|---|
| `streak-keeper-728x90-en.png` / `-gr.png` | Leaderboard: top of page, between sections |
| `streak-keeper-300x250-en.png` / `-gr.png` | Sidebar / in-article square |
| `streak-keeper-1200x628-en.jpg` / `-gr.jpg` | Article header image, Facebook / X / Discord link previews (use the JPG: about 240 KB instead of 1.2 MB for the PNG) |

```html
<a href="https://chromewebstore.google.com/detail/streak-keeper-for-twitch/kmmhgigkofcbbppbkdnflghckpbaapif" target="_blank" rel="noopener">
  <img src="/wp-content/uploads/streak-keeper-728x90-gr.png" width="728" height="90" alt="Streak Keeper for Twitch: free in the Chrome Web Store" style="max-width:100%;height:auto">
</a>
```
Change the file name and `width`/`height` for the other sizes (300 × 250, 1200 × 628).

## 3. Short texts for posts

**EN**
> Never lose a Twitch watch streak again. Streak Keeper watches the channels you pick on your schedule, auto-claims Channel Points bonuses and runs two streams at once. Free for Chrome and Opera GX: https://chromewebstore.google.com/detail/streak-keeper-for-twitch/kmmhgigkofcbbppbkdnflghckpbaapif

**GR**
> Μη χάσεις ξανά το watch streak σου στο Twitch. Το Streak Keeper βλέπει τα κανάλια που διαλέγεις με το δικό σου πρόγραμμα, μαζεύει αυτόματα τα bonus Channel Points και τρέχει δύο streams ταυτόχρονα. Δωρεάν για Chrome και Opera GX: https://chromewebstore.google.com/detail/streak-keeper-for-twitch/kmmhgigkofcbbppbkdnflghckpbaapif

Keep "Not affiliated with Twitch" (or the Greek line) near the banner where there's room, and don't add Twitch's own logo. The name "for Twitch" is fine; the logo is Twitch's trademark.

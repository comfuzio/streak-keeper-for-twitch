# Suggested channels: how to manage the list

The extension's dashboard shows a "Suggested channels" card. Users can open a
channel or press **+ Add** to put it in their own list. Nothing is watched
automatically, and users can hide the card (Settings › "Show suggested channels").

## Where the list lives

Upload `promos.json` so it is served at exactly:

    https://e-arena.gr/streak-keeper/promos.json

The extension downloads it about every 6 hours (only while the card is turned on).
If the file is missing or broken, it shows the two built-in channels
(ogcomfuzio, nalaplayss) instead. Changes need no new extension version.

## Format

```json
{
  "promoteUrl": "https://e-arena.gr/your-promo-page",
  "channels": [
    { "name": "ogcomfuzio", "label": "Developer", "text": "Made this extension. Follow if you like it!" },
    { "name": "nalaplayss", "label": "Featured", "text": "Let's help her reach 1,000 followers!" },
    { "name": "somestreamer", "sponsored": true, "text": "Chill Valorant every evening", "from": "2026-12-20", "until": "2026-12-26" }
  ]
}
```

| Field | Rules |
|---|---|
| `promoteUrl` | Where the "Promote your channel here" link goes. Must start with `https://`. Put your contact email and PayPal on that page, not in the JSON. |
| `name` | Twitch login (letters, digits, underscore). A full twitch.tv URL also works. |
| `label` | Small tag next to the name, up to 16 characters. Ignored when `sponsored` is true. |
| `sponsored` | `true` for anything paid. The tag then always reads **Sponsored**; keep this for every paid slot, it's what keeps the store listing honest. |
| `text` | One line under the name, up to 140 characters. |
| `from` / `until` | Optional dates (`YYYY-MM-DD`, user's local time, both days included). Outside the range the channel is hidden, so paid slots expire on their own. |

At most 6 channels are shown at once, in the order of the file. Put the
permanent ones (developer, featured) first.

## Checking it

Open the URL in a browser: it must show the JSON text, not a web page or a 404.
You can paste it into https://jsonlint.com to catch a missing comma.

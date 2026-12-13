# FeedHarvest – Post & Comment Exporter

A Chrome extension that exports Facebook posts (from groups, Pages and profiles) and
comments (from single posts, or in batch from collected posts) to CSV or JSON.
It works on the pages you have open in your logged-in browser. It doesn't use the
Facebook API, and data never leaves your computer.

## Features
- Export posts from groups, Pages, profiles and your News Feed
- Export a single post together with all its comments and replies
- Batch mode: collect posts first, then export the comments of each one automatically
- Filters, limits and adjustable delays, with an automatic stop if Facebook shows a rate-limit warning
- CSV (opens in Excel and Google Sheets, emojis included) or JSON
- Everything stays in your browser: no accounts, no servers, no tracking

## Install
Requires Chrome 116 or newer (or another Chromium browser such as Edge or Brave).

1. Go to the [latest release](https://github.com/mkanabi/FeedHarvest/releases/latest) and
   download `feedharvest-<version>.zip` (under **Assets**).
2. Unzip it into a folder you'll keep, for example `Documents\FeedHarvest`.
   Chrome loads the extension from this folder, so don't delete it.
3. Open `chrome://extensions` and turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the unzipped folder (the one that contains `manifest.json`).
5. Click the FeedHarvest icon in the toolbar to open the side panel. Pin it from the
   puzzle-piece menu to keep it visible.

**Updating:** download the new release, replace the files in the same folder, then click
the reload button on the FeedHarvest card in `chrome://extensions`. Your collected data and
settings are kept.

Developers can instead `git clone` this repository and load the project folder the same way.

## Use
| You're on…                    | The main button does…                                   |
|-------------------------------|---------------------------------------------------------|
| A group                       | Scrape posts (use "Sort this group by newest posts" first if you set a date limit) |
| A Page or profile             | Scrape posts                                            |
| Your News Feed                | Scrape posts                                            |
| A single post (or post popup) | Scrape the post and its comments                        |

If the tab isn't on Facebook, the panel shows an **Open Facebook** button.

When you open a Facebook page that can be scraped, a small card in the corner asks if you
want to scrape it. **Yes, scrape it** opens the panel and starts right away. Tick
**Don't show this again** to turn the card off; turn it back on under **General** in the panel.

**Batch** (in the panel): after collecting posts, opens each one in a new tab, one
at a time, and scrapes its comments. Keep the panel open while it runs.

## Export
Data is saved as it is collected, so closing the panel or the tab loses nothing.
Export from the **Collected** card:
- `posts_*.csv`: one row per post
- `comments_*.csv`: one row per comment or reply; `post_id` links to the posts file, `parent_id` links a reply to its comment
- `feedharvest_*.json`: both lists

**Clear data** deletes everything collected. Your settings are kept.

## Settings
- **Limits:** max posts per run, max comments per post, max run time, and a date to stop at (older posts).
- **Speed:** random delay ranges between clicks and between scrolls. There are minimum floors that can't be lowered.
- **Post filters:** include or exclude keywords, minimum reactions and comments, skip sponsored posts, expand "See more".
- **Comment options:** switch to "All comments", include replies.
- **General:** show or hide the "scrape this page?" card on Facebook.
- **Safety:** if Facebook shows a "temporarily blocked" or "going too fast" warning, or sends you to a checkpoint or login page, everything stops.

## Known limits
- Facebook must be in **English**, because the buttons are matched by their English labels.
- Reaction counts are approximate when Facebook shows "Name and 45 others".
- Facebook changes its page code often. The selectors are at the top of `content.js`
  (`COMMENT_SEL`, `FEED_SEL`, `POST_LINK_RE`, the `*_RE` button patterns).

## Build
```powershell
./build.ps1
```
Creates `dist/feedharvest-<version>.zip` with only the files the extension needs,
ready to upload to the Chrome Web Store.

## License
[MIT](LICENSE)

## Disclaimer
FeedHarvest is not affiliated with, endorsed by or sponsored by Meta Platforms, Inc.
Facebook is a trademark of Meta Platforms, Inc.

Automated collection may be against Facebook's Terms of Service, and Facebook can limit
accounts that act too fast. Use this tool at your own risk, keep the delays reasonable,
and use any data you export lawfully, including data-protection laws such as GDPR.

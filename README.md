# TA motion

Client viewing site for the Travel Agency web animations (Newbody). Static site, no build step.

## What is where
- `index.html` — the page: lime nav, hero reel (drawn live from the engines), one block per piece.
- `looks.js` — every look on the site, one settings line each. **This is the file to edit when a look changes.**
- `engines/` — the four animation engines. Each file is also the full Lab when opened on its own; the page loads it with `?embed` so only the animation shows.
- `posters/` — one still per look (thumbnails, and shown while an engine loads). Made by `tools/posters.py`.

## Changing a look
1. Replace that look's `settings` line in `looks.js` (or add `settings` to an empty slot to make a new alternate).
2. Run `python3 tools/posters.py` to refresh the stills.
3. Commit and push. Vercel redeploys on its own.

## Vercel
Import this repo, framework preset "Other", no build command, output directory left empty.

## Also here
- `export.js` — exports rendered frame by frame from the engines: MP4 (H.264), looping GIF, transparent WebM (two VP9 streams, alpha in BlockAdditions).
- `vendor/mp4-muxer.js` — MP4 container writer (MIT licence, by Vanilagy).

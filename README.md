# TA motion

Client viewing site for the Travel Agency web animations (Newbody). Static site, no build step.

## What is where
- `index.html` — the page: header, lime nav, hero reel, one block per piece.
- `looks.js` — every look on the site, one settings line each. **This is the file to edit when a look changes.**
- `engines/` — the four animation engines. Each file is also the full Lab when opened on its own; the page loads it with `?embed` so only the animation shows.
- `posters/` — one still per look (thumbnails, and shown while an engine loads). Made by `tools/posters.py`.
- `img/` — Newbody logo and header lines, exported from Figma.
- `*.webm` — pre-rendered clips, used only by the hero reel for now.

## Changing a look
1. Replace that look's `settings` line in `looks.js` (or add `settings` to an empty slot to make a new alternate).
2. Run `python3 tools/posters.py` to refresh the stills.
3. Commit and push. Vercel redeploys on its own.

## Vercel
Import this repo, framework preset "Other", no build command, output directory left empty.

## Still to build
Real Adjust sliders, exports (video, GIF, transparent WebM), live hero reel with cursor and scroll modes.

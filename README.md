# Negrocious Nedu · Episode 19

A scroll-driven birthday "documentary" for Nedu's 19th (7 December 2026), made by Favour.
You scroll and the page plays like a short film: letterbox bars, a chapter HUD, film grain,
a soundtrack, 3D photos flying past, and a 3D birthday cake at the end that you can blow out.

## Chapters

| # | Chapter | What happens |
|---|---------|--------------|
| 00 | Prologue / Cold Open | Title card, the "Nedu → nudes" anagram, the origin narration |
| 01 | The Origin | JUPEB, rice & fish, no sharing |
| 02 | The Glow | The lightskin spec sheet |
| 03 | UNILAG, CompSci | A chat replay that scrolls with you |
| 04 | DevFest Lagos '26 | A tunnel of 10 photos with a barrel roll and subtitles |
| 05 | 3AM Beta Tester | Terminal log of late-night game testing |
| 06 | The Receipts | Animated chat stats and a live, compounding soda-debt counter |
| 07 | Official Statement | A memo that self-destructs as you scroll |
| 08 | Sasageyo | The demands, plus a ₦5,000 button that runs away from you |
| 19 | Happy Birthday | The 3D cake: tap it, or blow into the mic, to put the candle out |
| — | End Credits | Rolling credits and a replay button |

## Tech

Plain HTML, CSS and JavaScript with no build step. Libraries come from CDNs (see `index.html`):

- **Three.js** (WebGL scene: photos, falling maple leaves, dust, the 3D cake, a post-processing pass)
- **GSAP + ScrollTrigger** (scroll choreography)
- **Lenis** (smooth scrolling)
- **canvas-confetti** (celebrations)
- Web Audio API (the scene pulses to the bass of the soundtrack)

Without WebGL2 it falls back to flat photos and a CSS cake.

## Files

```
index.html          page structure and all the copy
style.css           styling, layout, mobile rules
main.js             WebGL scene, scroll timelines, audio, easter eggs
assets/photos/      the photos (referenced by name in each section's data-photos attribute)
assets/music/       the soundtrack ("Shinzou wo Sasageyo", Wood Pedroso cover)
```

## Run it locally

The page uses ES modules, so it has to be served over HTTP; opening `index.html` straight from disk won't work.

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. Blowing into the mic needs `https://` or `localhost`.

## Deploy

It's a static site, so any static host works (GitHub Pages, Netlify, Vercel): publish the repository root.

## Editing

- **Text:** everything is in `index.html`.
- **Photos:** drop a `.jpg` into `assets/photos/` and add its name (without `.jpg`) to a section's `data-photos` list.
- **Section length:** the `--h` style on each section sets how long it stays on screen while you scroll.
- **Stats:** the `data-count` values in the Receipts chapter.

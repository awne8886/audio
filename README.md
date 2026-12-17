# One Beep

A song, rebuilt from copies of one short sound.

Choose a song and a beep (record one, pick a file, or use the built-in 440 Hz beep), press **Rebuild**, and the page rebuilds the song from copies of that beep. Then a one-minute film shows how it was done, using your own numbers. Everything runs in your browser. Your files never leave the device: there is no server, no account and no tracking.

Two ways to rebuild:

- **Exact.** Sounds like the song. Only the tone of your beep is used, and it disappears into the music. The rebuilt song matches the original to 60 dB or better.
- **Keep my sound.** Sounds like your beep playing the song.

## Put it online from your phone (GitHub Pages)

You need a free GitHub account. Each step works in the phone's browser.

1. Get the files as a zip: on this repository's GitHub page tap **Code → Download ZIP** (or use the zip you were sent), then unzip it. On iPhone, tap it in the Files app. On Android, open it in Files.
2. Go to **github.com**, tap **+** (top right), then **New repository**. Give it a name, for example `one-beep`, choose **Public**, and tap **Create repository**.
3. On the new repository's page, tap **uploading an existing file**. Select **all** the unzipped files: `index.html`, `style.css`, the `.js` files and the four `.woff2` fonts. They go in the top level of the repository, not inside a folder. Tap **Commit changes**.
4. Open **Settings → Pages**. Under **Build and deployment**, set **Source** to **Deploy from a branch**. Set **Branch** to **main** and the folder to **/ (root)**. Tap **Save**.
5. Wait a minute or two and refresh the Pages settings. The address appears at the top, something like `https://your-name.github.io/one-beep/`. Open it.

The site uses relative links only, so it also works inside a sub-folder of another site. Any static host will do; nothing needs building.

## Check that it works on your device

Open the site with `?selftest` at the end, for example `https://your-name.github.io/one-beep/?selftest`. The page runs every self-test on your device and shows PASS or FAIL with the measured number. It also lists the browser, the number of cores and the WebGL limits. **Copy report** puts all of it on the clipboard.

The same tests run on a computer with Node.js: `node selftest.js`.

## The files

| File | What it does |
| --- | --- |
| `index.html` | The page: start, working, film and result screens |
| `style.css` | The look |
| `app.js` | Screens, audio playback, recording, the worker pool |
| `dsp.js` | The maths: MDCT copies, the overtone cancelling, beep analysis, Keep my sound, the demo song, WAV files |
| `worker.js` | Runs the heavy work off the main thread (1–4 workers) |
| `film.js` | The 14 scenes of the film, drawn from the real data: LED-oscilloscope waves, marker notes, dot wipes |
| `fx.js` | The look: the LED wall behind every screen (it follows the music), decoding titles, the palette |
| `gl.js` | WebGL2 drawing of the dots, the picture and the cloud |
| `mic-worklet.js` | Records the microphone |
| `selftest.js` | The self-tests (browser and Node) |
| `*.woff2` | Doto (dot-matrix), Inter and JetBrains Mono under the SIL Open Font License 1.1; Permanent Marker under the Apache License 2.0 |

## Limits

- Songs up to 6 minutes on phones and 10 minutes on computers. For a longer song you pick the part to use.
- The beep is trimmed to at most 3 seconds.
- The browser has to decode the song file. If it can't, save the song as MP3 or WAV and try again.
- Needs WebGL2 for the film's dots. Without it the rebuild still works, and the page says why the dots are missing.

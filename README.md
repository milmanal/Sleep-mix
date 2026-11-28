# Sleep Mix

A sleep-focused mixer that runs entirely in the browser. It layers your Spotify music, podcasts or audio files over live-generated sleep sounds, gives every layer its own volume, and ends with a sleep timer that fades everything out.

## What it does

Hear it: [`samples/deep-meditation-sample.mp3`](samples/deep-meditation-sample.mp3) (the *Deep meditation* preset: drone and distant choir) and [`samples/soundbath-sample.mp3`](samples/soundbath-sample.mp3) (an earlier version of *Sound bath*).

- **Sound meditation**: a deep A-major drone modelled on a measured reference recording (55 Hz bass, slowly breathing detuned pad), a soft, distant "aah" voice singing a slow melody in the same key, with a full **voice editor** (voice source, your own uploaded clip or link, key, scale, allowed notes, range, phrase and gap lengths, harmony, singers per note, detune, vibrato, fades, distance, reverb, width), and an Evolve control that lets the drone drift over minutes. Plus singing bowls, crystal bowl drone, gong and chimes, all tuned to A.
- **Sleep sounds, generated live** (no audio files): rain, distant thunder, ocean waves, wind, fireplace, forest stream, summer night, fan, brown/pink/white noise, binaural beats (delta/theta, needs headphones), plus a loop of your own file. Each layer has a volume and a character control (intensity, swell, crackle…). Includes presets, and you can save your own.
- **Spotify**: search, your playlists, Liked songs and a "sleep queue". Play in the browser or control any Spotify Connect device (e.g. your phone). Has its own volume and follows the mix and the timer fade.
- **Podcasts & audio**: search the Apple Podcasts directory, or paste an RSS feed, MP3 link or local file. **Speed 0.5×–2×**, keep pitch or let it drop ("slowed"), muffle and reverb. Episodes resume where you fell asleep.
- **Mix**: master volume and a music ↔ ambience balance.
- **Sleep timer**: 15 min–2 h with a 1–30 min fade, then everything pauses.

## Limitations

- **You can't change the speed of a Spotify track.** Spotify streams are DRM-protected, and its Web Playback SDK offers no playback-rate control or audio access. Speed and effects only work on podcasts, links and files. Most podcasts on Spotify are also published by RSS, so you can find them under *Podcasts*.
- Spotify playback control requires **Premium**.
- Spotify's in-browser player doesn't run in mobile browsers. On a phone, open the Spotify app and pick it under **Play on**. Sleep Mix then acts as a remote, and the sleep sounds play from the browser.
- Some podcast hosts don't allow browsers to process their audio. For those episodes muffle and reverb are disabled, but speed and volume still work.
- On phones, the "keep playing with the screen locked" option is best-effort. iOS in particular may suspend the browser.

## Spotify setup (one time)

1. Go to <https://developer.spotify.com/dashboard> and create an app. Tick **Web API** and **Web Playback SDK**.
2. Add the Redirect URI that the app shows you, e.g. `https://milmanal.github.io/Sleep-mix/`
3. Under **User Management**, add the email address of your Spotify account (apps in development mode only work for listed users).
4. Paste the app's **Client ID** into Sleep Mix and press **Connect**.

Authentication uses PKCE, so there's no client secret and no server. Tokens stay in your browser's localStorage.

## Hosting

The site is static: `index.html`, `css/`, `js/`. To serve it with GitHub Pages: **Settings → Pages → Deploy from a branch**, pick the branch, folder `/ (root)`.

Local: `python3 -m http.server` → <http://localhost:8000> (add `http://127.0.0.1:8000/` as a Spotify redirect URI if you want to log in locally; Spotify does not accept `localhost`).

## Credits

The default soft voice (`samples/voice/`) and the alternative generated choir (`samples/choir/`) were made with ElevenLabs sound effects for this app, then cut to their steadiest parts and pitch-measured. Other voices are streamed from [midi-js-soundfonts](https://github.com/gleitz/midi-js-soundfonts): Musyng Kite and FatBoy soundfonts (CC BY-SA 3.0) and FluidR3 (CC BY 3.0). Everything else is synthesized in the browser.

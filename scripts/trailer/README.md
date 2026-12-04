# scripts/trailer

The scripts that record the app footage for Crunch Code's release trailer (one video file per scene), and cut it
to the music with a moving camera and the trailer's words.

- **What it records**: the real app, on a throwaway test server (its own port, a data folder in the system temp
  folder, the mock model and the fake CLIs from `scripts/fixtures/`). No real model or API is called. Port 3939 and
  the real data folder are never used.
- **Scripted, not live**: the answers, tools and approvals come from the mock and from the dev replays
  (`web/dev/replay.json`, `web/dev/raid-replay.json`), with their words replaced by `content.mjs`. The mock model is
  shown as **Crunch Agent**: a scripted answer never carries the name of a real product. The model menu scene shows
  the app's own menu. The SHOP scene gives the test server's record Cr through the progress API (`earn`), as a page
  reports the Cr it made.
- **Same frames on every run**: `inject.mjs` gives the page its own clock (timers, `requestAnimationFrame`,
  `performance.now`, `Date`, CSS animations) and a fixed random seed. `record.mjs` moves that clock 1/fps seconds per
  frame and pipes each screenshot into ffmpeg (H.264 MP4 or VP9 WebM). No frame is kept on disk.
- **Not a test**: no test runs these scripts. They depend on the screen's elements and dev switches (`?replay`,
  `?demo=<ms>`, `?boss=cmd`, `?hazard`, `?tier`, `?shop`, element ids). When the screen changes, a scene may stop
  working: fix `scenes.mjs`.
- **No music or video in the repository**: the videos go to the folder given with `--out`. Keep `--out` outside the
  repository. The music track and the finished trailer are not part of this repository.

## Recording

Needs Chrome or Edge and ffmpeg on PATH (nothing is installed by these scripts).

```
node scripts/trailer/record.mjs --list
node scripts/trailer/record.mjs --out <folder outside the repo> --lang ja --scene all --scale 2 --crf 18 --no-cuts
node scripts/trailer/record.mjs --out <folder> --lang en --scene 04-boss-tension-parry,tap-coins --scale 2 --crf 18
```

Options: `--lang ja|en`, `--fps 60`, `--scale 2` (3840×2160: the camera zooms in up to 2.6 times and stays sharp),
`--crf 18` (the H.264 quality; at `--scale 2` the default 14 makes about 17 MB a second), `--no-cuts` (no extra files
for the parts of a take), `--format mp4|webm`, `--port 3973`, `--min-free-gb 3` (stops before a scene when the output
drive has less free space). The output is `<out>/<lang>/<scene>.mp4`, and next to it `<scene>.json`: the scene's
marks (the second the BOSS came, the SEND …), the boxes of the screen's parts (the ARENA, the COMBO box, the Cr
counter … in CSS px) and its size. One still per scene goes in `stills/`.

At `--scale 2` a run holds a 4K page and a 4K encoder in memory: run one or two at a time. With four at once,
Windows grew its page file on the system drive by several GB.

## The edit

`edit.mjs` makes the trailer from the recorded scenes, in three passes:

1. **The camera** (`camera.mjs`): each frame, a page in a headless browser draws the recorded app as boards over a
   dark stage of dots and scanlines, tilted in 3D, zoomed into a box of the screen (the ARENA, the COMBO box …),
   kicked in on the beats, shaken and split into red / green / blue on the hits, held for a few frames on a hit
   (hit stop) and slowed down before a drop. Several boards side by side show several sessions at once. The footage
   comes from a small server in `edit.mjs`: one ffmpeg per board reads its scene forward and hands out each frame
   as a JPEG, scaled only as far as the camera's closest look needs.
2. **The words** (`titles.mjs`): the app's fonts (`web/fonts/`), the brand logo and colours, on a transparent layer.
   They slam in from twice their size on the beat.
3. **ffmpeg** lays the words and the music over the camera's picture and fades both out.

The cut, the camera, the hits and the words' times are in `timeline.mjs`, counted in beats of the track (about 150
BPM: a beat is 0.3996 s, measured over 64 beats; beat 0 is 1:38.47, a kick whose pitch falls as the bass drops out;
the drop is beat 56 and the end card's hit beat 120; the trailer starts 2 beats before beat 0, at 1:37.671, and ends
with the track's last chord). Another track needs its own beats there: the times of its hits, measured on the low
end. The words are in `content.mjs` (`TITLE_WORDS`, Japanese and English). The music is a file outside the
repository, given on the command line:

```
node scripts/trailer/edit.mjs --music <track file> --src <record.mjs --out folder> --out <folder outside the repo> --lang ja
node scripts/trailer/edit.mjs --src <folder> --out <folder> --frames 20.3,23.2
```

Options: `--music-start` (the second of the track the trailer starts at; default 97.671), `--version v3`,
`--only trailer,loop,stills`, `--frames` (only these seconds, as PNGs: the camera, the words and both; for looking at
a moment without making the whole trailer). It writes `trailer-<lang>-<version>.mp4` (1920×1080, 60 fps, H.264 about
15 Mbps + AAC), `loop-<lang>-<version>.mp4` / `.webm` (the site's 12.8 s loop: 8 bars of the camera's picture, no
words, no sound, 1280×720, its end blended into its start) with `-poster.png` (a still for the site's frame), and one
still per cut with `thumb.png` (the first frame). The camera's and the words' passes are kept in `work-<lang>/` and
used again while nothing they come from changed. `--out` is refused inside the repository.

A hit gets one short white flash (at most 0.75 opacity, under 0.2 s; three in the whole trailer), never a run of
flashes. The loop has no flash.

## Files

- `record.mjs`: starts the test server, one browser per scene, the frame loop, ffmpeg, the marks and boxes, stills
- `scenes.mjs`: each scene: the page to open, its size, what happens when (clicks, taps, a held button, keys), the
  marks, the boxes to measure (`RECTS`)
- `content.mjs`: the words shown instead of the test words, the trailer's words (Japanese and English), and the
  text that is never painted (the test folder's path, the user's name)
- `inject.mjs`: the script put into the page (the clock, the seed, the text mask, the replay files)
- `timeline.mjs`: the track's beats, the shots (footage, camera, speed, hit stops), the hits, the words' times, the
  site's loop
- `camera.mjs`: the shots → one draw list per frame, and the page that draws it
- `titles.mjs`: the page that draws the words
- `edit.mjs`: the frame server, the three passes, the loop, the stills

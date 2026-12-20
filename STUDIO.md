# Device-local video editing

1. In Marketing → Marketing Studio → Creative projects, create a video project. Choose Video production and verify the project and selected product. The editor loads on demand. Script and storyboard JSON remain separate from the timeline.
2. Choose vertical (720 × 1280), square (900 × 900) or landscape (1280 × 720). Pick a track and add a matching file at the playhead. The image and logo tracks accept PNG, WebP or JPEG. Use MP4 or WebM video your browser decodes. Video sound is muted. Add music and narration separately using audio files. New clips default to three seconds. Shorten the duration for shorter files.
3. Select a clip to set its start and length. Trim in is the starting offset inside a source. Move the playhead within a clip to split it. Later visual layers cover earlier layers. Apply fade edges or add a text track for timed captions. Text is drawn into the picture. Logos sit in the upper left. Use a separate caption clip for each cue. Review overlaps and wrapping.
4. For narration on supported devices choose Record voiceover, grant microphone permission only if desired, finish recording and save the recording to your own device. Import that file on the voice track. Set each audio track volume between zero and one. Avoid clipping by reducing the levels of overlapping tracks.
5. Check the saved version before leaving. SQLite stores filenames, layer settings and captions, never local video or audio bytes. Each save checks the project owner and previous version. Twelve versions are retained per project. Undo and redo are session-local. Restoring a saved version creates another edit. Edits from a stale session are rejected. If a save fails keep the tab open and preserve edits before reloading.
6. On reopening, choose each original file with the matching name and track type and add it to reattach. Matching uses filenames only. Confirm the content before export. Unload releases the local source. Remove clip updates the timeline. Retained versions still contain filenames and text. Exported video and voice files live only where you save them.
7. Preview, then choose a supported format and Render video. Keep the tab visible for real-time capture. Stop cancels the active render. Check the downloaded file for correct picture, sound and duration before manually publishing. Capture timing and codecs depend on the browser. A browser MP4 may contain VP9 and Opus. For a more widely supported H.264 and AAC variant use the optional command below with your own trusted browser export and an installed FFmpeg with libx264 and AAC.

```sh
node scripts/export-video.js prism.mp4 delivery.mp4
ffprobe -v error -show_streams delivery.mp4
```

The conversion is local, sets 30 fps, normalizes existing audio and refuses to overwrite an existing output. Stop with Ctrl+C and use a fresh destination on retry. No URL input, account, publishing, model installation or paid service is involved. Local hardware and electricity are required.

Limits include 24 clips, five minutes, 128 MiB imported files, 16 megapixels per image and 32 megapixels total. Export stops at 160 MiB. Large inputs can still exhaust limited browser memory. Codec support, microphone permissions, real-time rendering, seek accuracy and background behavior vary by platform. Waveform editing, automatic transcription, remote rendering, generative models and direct delivery remain outside this increment.

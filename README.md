# Sound Lower

<img width="813" height="763" alt="image" src="https://github.com/user-attachments/assets/cb3e6524-26f8-47e6-bec7-c0358d0dc468" />

A local audio editor for recreating the sound of old mobile phones. Requires Node.js 20 or newer.

```powershell
npm start
```

Open the address printed by the server, usually [http://127.0.0.1:4173](http://127.0.0.1:4173). The app starts in English. Use the **Language** menu to switch to Russian or Simplified Chinese. Your selection is saved in the browser.

Drop in an audio file or put it in the `songs` folder and refresh the list. Choose a preset, press **Play**, and adjust the sliders while listening. Click the waveform or use the ±5-second buttons to seek. When the page has focus, Space controls playback and the arrow keys seek.

Use **Original** to compare without effects. Player volume only affects monitoring. **Preview codec** prepares the compressed track and resumes from the current position. Live preview approximates the bitrate effect with a high cut.

**Speed / Nightcore** changes playback speed and pitch together. Try 125%. Adjust **Bass boost** and **Bass filter frequency** to control the low end. These effects also apply to exports. The waveform and time display use the original track position.

WAV export is built in. MP3, Opus, and AMR-NB require FFmpeg with the corresponding encoders in PATH. Set `FFMPEG_PATH` to point to a specific executable, or `PORT` to choose a server port. The server listens on `127.0.0.1`. There are no npm dependencies.


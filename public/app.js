const $ = id => document.getElementById(id);
const specs = [
  ['hz', 'hz', 500, 48000, 100, 8000, 'unitHz'],
  ['bits', 'bits', 1, 16, 1, 8, 'unitBits'],
  ['hp', 'hp', 20, 3020, 10, 300, 'unitHz'],
  ['lp', 'lp', 200, 20000, 50, 3400, 'unitHz'],
  ['drive', 'drive', 0, 36, 1, 6, 'unitDb'],
  ['noise', 'noise', 0, 100, 1, 7, '%'],
  ['dropout', 'dropout', 0, 100, 1, 0, '%'],
  ['mix', 'mix', 0, 100, 1, 100, '%'],
  ['speed', 'speed', 70, 175, 1, 100, '%'],
  ['bass', 'bass', 0, 24, 1, 0, 'unitDb'],
  ['bassHz', 'bassHz', 35, 300, 5, 120, 'unitHz']
];
const presets = [
  ['ringtone', [8000, 8, 300, 3400, 6, 7, 0, 100], true, 'amr', 12.2],
  ['flip', [6000, 5, 550, 2650, 16, 17, 0, 100], true, 'mp3', 16],
  ['badSignal', [4000, 4, 420, 1950, 9, 24, 35, 100], true, 'amr', 4.75],
  ['digital', [1200, 2, 650, 1900, 21, 32, 45, 100], true, 'opus', 6]
];
const names = { wav: 'WAV / PCM', mp3: 'MP3', opus: 'Opus', amr: 'AMR-NB' };
const extensions = { wav: 'wav', mp3: 'mp3', opus: 'opus', amr: 'amr' };
let formats = {};
let canDecode = false;
let context, audioReady, worklet, gain, source, track, codedTrack, codedBlob;
let fileName = '';
let mode = 'live';
let offset = 0;
let started = 0;
let timelineRate = 1;
let loopDuration = 0;
let loadId = 0;
let displayedTrack = 0;
let revision = 0;
let encoding = false;
let peaks = [];
let status = { text: '', error: false };
let language = 'en';
let catalogs = {};
let languageReady = false;

for (const [id, label, min, max, step, value, unit] of specs) {
  const box = document.createElement('div');
  box.className = 'slider';
  box.innerHTML = `<label for="${id}"><span data-i18n="${label}"></span><output id="${id}-out" for="${id}"></output></label>
    <input id="${id}" type="range" min="${min}" max="${max}" step="${step}" value="${value}">`;
  $('sliders').append(box);
  $(id).addEventListener('input', settingsChanged);
  $(id).dataset.unit = unit;
}

for (const [name, values, mono, codec, rate] of presets) {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.i18n = name;
  button.addEventListener('click', () => applyPreset(values, mono, codec, rate));
  $('presets').append(button);
}

function t(key, params = {}) {
  const pattern = catalogs[language]?.[key] ?? catalogs.en?.[key] ?? key;
  return pattern.replace(/\{(\w+)\}/g, (_, name) => params[name] ?? '');
}

function number(value) {
  return value.toLocaleString(language);
}

function showError(error, fallback) {
  if (error.message === 'requestError') {
    message('requestError', true, { status: error.cause });
  } else if (Object.hasOwn(catalogs.en || {}, error.message)) {
    message(error.message, true);
  } else {
    console.error(error);
    message(fallback, true);
  }
}

function setLanguage(next) {
  language = Object.hasOwn(catalogs, next) ? next : 'en';
  document.documentElement.lang = language;
  $('language').value = language;
  for (const element of document.querySelectorAll('[data-i18n], [data-i18n-label], [data-i18n-title]')) {
    if (element.dataset.i18n) element.textContent = t(element.dataset.i18n);
    if (element.dataset.i18nLabel) element.setAttribute('aria-label', t(element.dataset.i18nLabel));
    if (element.dataset.i18nTitle) element.title = t(element.dataset.i18nTitle);
  }
  updateControls();
  message(status.text, status.error, status.params);
}

function message(text, error = false, params = {}) {
  status = { text, error, params };
  $('status').textContent = text ? t(text, params) : '';
  $('status').dataset.error = error;
}

async function library() {
  const response = await fetch('/api/library');
  if (!response.ok) throw new Error('libraryError');
  const data = await response.json();
  const selectedSong = $('library').value;
  $('library').replaceChildren(new Option(t(data.songs.length ? 'library' : 'emptyLibrary'), ''));
  for (const name of data.songs) $('library').add(new Option(name, name));
  $('library').value = data.songs.includes(selectedSong) ? selectedSong : '';
  canDecode = data.ffmpeg;
  if (JSON.stringify(formats) !== JSON.stringify(data.formats)) {
    const previous = $('codec').value;
    formats = data.formats;
    $('codec').replaceChildren(...['wav', ...Object.keys(formats)].map(key => new Option(names[key], key)));
    $('codec').value = previous === 'wav' ? (formats.amr ? 'amr' : Object.keys(formats)[0] || 'wav') : previous;
    if (!$('codec').value) $('codec').value = 'wav';
    configureRate(12.2);
  }
  updateControls();
}

function configureRate(target = 24) {
  const rates = formats[$('codec').value] || [];
  const closest = rates.reduce((best, rate, index) => Math.abs(rates[best] - target) <= Math.abs(rate - target) ? best : index, 0);
  $('bitrate').max = Math.max(0, rates.length - 1);
  $('bitrate').value = closest;
  settingsChanged();
}

function bitrate() {
  return formats[$('codec').value]?.[Number($('bitrate').value)];
}

function speed() {
  return Number($('speed').value) / 100;
}

function settings() {
  return { ...Object.fromEntries(specs.map(([id]) => [id, Number($(id).value)])), mono: $('mono').checked };
}

function liveSettings() {
  const rate = bitrate();
  const codec = $('codec').value;
  const codecCutoff = codec === 'amr' ? Math.min(3400, 1900 + rate * 125)
    : rate && rate <= 48 ? 600 + rate * 270 : null;
  return { ...settings(), codecCutoff };
}

function settingsChanged() {
  revision++;
  codedTrack = codedBlob = null;
  if (mode === 'encoded') switchMode('live');
  if (mode === 'live' && source && timelineRate !== speed()) {
    const now = context.currentTime;
    offset = position(now);
    started = now;
    timelineRate = speed();
    source.playbackRate.setValueAtTime(timelineRate, now);
  }
  worklet?.port.postMessage(liveSettings());
  updateControls();
}

function applyPreset(values, mono, codec, rate) {
  specs.forEach(([id, , , , , initial], index) => { $(id).value = values[index] ?? initial; });
  $('mono').checked = mono;
  $('codec').value = formats[codec] ? codec : 'wav';
  configureRate(rate);
}

function updateControls() {
  const codec = $('codec').value;
  const rate = bitrate();
  const pcmRate = context?.sampleRate || 48000;
  const pcmBitrate = pcmRate * 16 * ($('mono').checked ? 1 : (track?.numberOfChannels || 2)) / 1000;
  $('bitrate-value').textContent = `${number(rate || pcmBitrate)} ${t('unitKbps')}${rate ? '' : ' · PCM'}`;
  for (const [id] of specs) {
    $(id + '-out').textContent = `${number(Number($(id).value))} ${t($(id).dataset.unit)}`;
  }
  $('library').options[0].textContent = t($('library').options.length > 1 ? 'library' : 'emptyLibrary');
  $('track').textContent = track ? fileName : t('drop');
  $('loaded').textContent = track ? t(track.numberOfChannels === 1 ? 'mono' : 'stereo') : '—';
  $('play').textContent = t(source ? 'pause' : 'play');
  $('bitrate').disabled = !rate;
  for (const id of ['play', 'back', 'forward', 'seek', 'original']) $(id).disabled = !track;
  $('encoded').disabled = !track || codec === 'wav' || encoding;
  $('download').disabled = !track || encoding;
  $('original').setAttribute('aria-pressed', mode === 'original');
  $('encoded').setAttribute('aria-pressed', mode === 'encoded');
  $('encoded').textContent = t(mode === 'encoded' ? 'returnLive' : 'listen');
  $('mode-label').textContent = t({ live: 'live', original: 'originalMode', encoded: 'encodedMode' }[mode], { codec: names[codec] });
  $('encoder-note').textContent = rate
    ? t('liveHint')
    : canDecode ? t('wavHint')
      : t('ffmpegHint');
}

async function prepareAudio() {
  if (!audioReady) {
    context = new AudioContext();
    audioReady = context.audioWorklet.addModule('/processor.js').then(() => {
      worklet = new AudioWorkletNode(context, 'degrade', {
        channelCount: 2, channelCountMode: 'clamped-max', channelInterpretation: 'discrete',
        outputChannelCount: [2], processorOptions: liveSettings()
      });
      gain = context.createGain();
      gain.gain.value = Number($('volume').value) / 100;
      worklet.connect(gain);
      gain.connect(context.destination);
    });
  }
  // Loading and waveform generation can finish even if playback awaits a gesture.
  context.resume().catch(() => {});
  await audioReady;
}

function checked(response) {
  if (!response.ok) {
    const errors = { 400: 'badRequest', 404: 'songNotFound', 413: 'fileTooLarge', 422: 'ffmpegFailed', 503: 'ffmpegUnavailable' };
    throw new Error(errors[response.status] || 'requestError', { cause: response.status });
  }
  return response;
}

async function decode(blob, signal) {
  signal?.throwIfAborted();
  try {
    return await context.decodeAudioData(await blob.arrayBuffer());
  } catch {
    signal?.throwIfAborted();
    if (!canDecode) throw new Error('unsupported');
    const response = checked(await fetch('/api/decode', { method: 'POST', body: blob, signal }));
    const wav = await response.arrayBuffer();
    const header = new DataView(wav);
    if (wav.byteLength >= 44 && header.getUint32(0) === 0x52494646) {
      // FFmpeg writes unknown RIFF and data sizes to stdout.
      header.setUint32(4, wav.byteLength - 8, true);
      for (let start = 12; start + 8 <= wav.byteLength;) {
        if (header.getUint32(start) === 0x64617461) {
          header.setUint32(start + 4, wav.byteLength - start - 8, true);
          break;
        }
        const size = header.getUint32(start + 4, true);
        start += 8 + size + size % 2;
      }
    }
    return context.decodeAudioData(wav);
  }
}

async function load(name, getBlob) {
  const id = ++loadId;
  message('reading');
  try {
    await prepareAudio();
    const blob = await getBlob();
    if (blob.size > 256 * 1024 * 1024) throw new Error('fileTooLarge');
    const buffer = await decode(blob);
    if (id !== loadId) return;
    if (buffer.duration <= 0) throw new Error('noAudio');
    pause();
    track = buffer;
    displayedTrack = id;
    mode = 'live';
    offset = 0;
    fileName = name;
    $('track').title = name;
    $('seek').max = track.duration;
    $('length').textContent = time(track.duration);
    buildPeaks();
    settingsChanged();
    message('');
  } catch (error) {
    if (id === loadId) showError(error, 'openError');
  }
}

function duration() {
  return track?.duration || 0;
}

function position(now = context?.currentTime) {
  if (!source) return offset;
  const current = offset + (now - started) * timelineRate;
  return source.loop ? current % loopDuration : Math.min(duration(), current);
}

function pause() {
  if (!source) return;
  offset = position();
  const previous = source;
  source = null;
  previous.stop();
  previous.disconnect();
  $('play').textContent = t('play');
}

function play() {
  const node = context.createBufferSource();
  node.buffer = mode === 'encoded' ? codedTrack : track;
  const bufferRate = mode === 'encoded' ? speed() : 1;
  const playbackRate = mode === 'live' ? speed() : 1;
  node.playbackRate.value = playbackRate;
  timelineRate = playbackRate * bufferRate;
  node.loop = $('loop').getAttribute('aria-pressed') === 'true';
  node.loopEnd = Math.min(duration() / bufferRate, node.buffer.duration);
  loopDuration = node.loopEnd * bufferRate;
  if (offset >= loopDuration) offset = 0;
  if (mode === 'live') worklet.port.postMessage('reset');
  node.connect(mode === 'live' ? worklet : gain);
  node.onended = () => {
    if (source !== node) return;
    source = null;
    node.disconnect();
    offset = duration();
    $('play').textContent = t('play');
  };
  started = context.currentTime;
  node.start(0, offset / bufferRate);
  source = node;
  $('play').textContent = t('pause');
}

function seek(seconds) {
  if (!track) return;
  const playing = Boolean(source);
  pause();
  offset = Math.max(0, Math.min(duration(), seconds));
  if (playing && offset < duration()) play();
}

function switchMode(next) {
  const playing = Boolean(source);
  pause();
  mode = next;
  updateControls();
  if (playing) play();
}

function time(seconds) {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function buildPeaks() {
  const channels = Array.from({ length: Math.min(2, track.numberOfChannels) }, (_, index) => track.getChannelData(index));
  const count = Math.min(track.length, 420);
  peaks = Array.from({ length: count }, (_, index) => {
    let peak = 0;
    const end = Math.floor((index + 1) * track.length / count);
    for (let i = Math.floor(index * track.length / count); i < end; i += 4) {
      for (const channel of channels) peak = Math.max(peak, Math.abs(channel[i]));
    }
    return peak;
  });
}

const canvas = $('wave');
const pen = canvas.getContext('2d');
let lastFrame = '';
function draw() {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const scale = window.devicePixelRatio || 1;
  const pos = position();
  const frame = `${width}:${height}:${scale}:${pos}:${mode}:${displayedTrack}:${language}`;
  if (frame !== lastFrame && width && height) {
    lastFrame = frame;
    if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
    }
    pen.setTransform(scale, 0, 0, scale, 0, 0);
    pen.clearRect(0, 0, width, height);
    pen.fillStyle = '#28351f';
    for (let x = 0; x < width; x += width / 16) pen.fillRect(x, 0, 1, height);
    pen.fillRect(0, height / 2, width, 1);
    const progress = duration() ? pos / duration() : 0;
    if (peaks.length) {
      const bars = Math.min(peaks.length, Math.floor(width / 3));
      const spacing = width / bars;
      for (let i = 0; i < bars; i++) {
        const x = i * spacing;
        const bar = Math.max(2, peaks[Math.floor(i * peaks.length / bars)] * (height - 6));
        pen.fillStyle = x < width * progress ? '#d5ea9b' : '#687e48';
        pen.fillRect(x, (height - bar) / 2, Math.max(1, spacing - 1.4), bar);
      }
      pen.fillStyle = '#fff2c4';
      pen.fillRect(Math.min(width - 1, width * progress), 0, 1, height);
    } else {
      pen.fillStyle = '#a7ba79';
      pen.font = '12px Consolas, monospace';
      pen.textAlign = 'center';
      pen.textBaseline = 'middle';
      pen.fillText(t('waveEmpty'), width / 2, height / 2);
    }
    $('seek').value = pos;
    $('elapsed').textContent = time(pos);
  }
  requestAnimationFrame(draw);
}

async function render(buffer, config, signal) {
  signal.throwIfAborted();
  const count = Math.min(2, buffer.numberOfChannels);
  const outputChannels = config.mono ? 1 : count;
  const frames = Math.ceil(buffer.length * 100 / config.speed);
  if (44 + frames * outputChannels * 2 > 256 * 1024 * 1024) {
    throw new Error('exportTooLong');
  }
  const channels = Array.from({ length: count }, (_, index) => buffer.getChannelData(index).slice());
  const worker = new Worker('/render.js', { type: 'module' });
  let onAbort;
  try {
    return await new Promise((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.wav);
      worker.onerror = () => reject(new Error('workerError'));
      worker.postMessage({ channels, outputChannels, config, sampleRate: buffer.sampleRate }, channels.map(channel => channel.buffer));
    });
  } finally {
    signal.removeEventListener('abort', onAbort);
    worker.terminate();
  }
}

const processingTimeout = 10_000;

async function encode(listen) {
  if (!track || encoding) return;
  if (listen && mode === 'encoded') return switchMode('live');
  if (listen && codedTrack) return switchMode('encoded');
  const serial = revision;
  const codec = $('codec').value;
  const rate = bitrate();
  const name = fileName.replace(/\.[^.]+$/, '') || 'track';
  const cached = codedBlob;
  const controller = new AbortController();
  const deadline = performance.now() + processingTimeout;
  const timeoutError = new Error('timeout');
  const checkTime = () => {
    if (performance.now() >= deadline) controller.abort(timeoutError);
    controller.signal.throwIfAborted();
  };
  let timer;
  encoding = true;
  updateControls();
  message('processing');
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort(timeoutError);
        reject(timeoutError);
      }, processingTimeout);
    });
    const processTrack = async () => {
      let result = cached || await render(track, settings(), controller.signal);
      checkTime();
      if (!cached && codec !== 'wav') {
        const response = checked(await fetch(`/api/encode?codec=${codec}&rate=${rate}`, {
          method: 'POST', body: result, signal: controller.signal
        }));
        result = await response.blob();
      }
      checkTime();
      const decoded = listen ? await decode(result, controller.signal) : null;
      checkTime();
      return { result, decoded };
    };
    const { result, decoded } = await Promise.race([timeout, processTrack()]);
    if (serial !== revision) {
      message('settingsChanged');
      return;
    }
    codedBlob = result;
    if (listen) {
      codedTrack = decoded;
      switchMode('encoded');
      message('previewReady');
    } else {
      const url = URL.createObjectURL(result);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${name}-lower.${extensions[codec]}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      message('downloadReady');
    }
  } catch (error) {
    showError(error, 'processingError');
  } finally {
    clearTimeout(timer);
    encoding = false;
    updateControls();
  }
}

function localFile(file) {
  if (!file) return;
  $('library').value = '';
  load(file.name, () => file);
}

$('upload').addEventListener('change', event => {
  localFile(event.target.files[0]);
  event.target.value = '';
});
window.addEventListener('dragover', event => event.preventDefault());
window.addEventListener('drop', event => {
  event.preventDefault();
  $('drop').classList.remove('drag');
  localFile(event.dataTransfer.files[0]);
});
$('drop').addEventListener('dragenter', () => $('drop').classList.add('drag'));
$('drop').addEventListener('dragleave', event => {
  if (!$('drop').contains(event.relatedTarget)) $('drop').classList.remove('drag');
});
$('library').addEventListener('change', event => {
  const name = event.target.value;
  if (name) load(name, async () => checked(await fetch('/api/song?name=' + encodeURIComponent(name))).blob());
});
$('refresh').addEventListener('click', () => library().catch(error => showError(error, 'libraryError')));
$('play').addEventListener('click', async () => {
  if (source) return pause();
  try {
    await context.resume();
    if (!source) play();
  } catch (error) {
    showError(error, 'playbackError');
  }
});
$('seek').addEventListener('input', event => seek(Number(event.target.value)));
$('back').addEventListener('click', () => seek(position() - 5));
$('forward').addEventListener('click', () => seek(position() + 5));
$('loop').addEventListener('click', () => {
  const loop = $('loop').getAttribute('aria-pressed') !== 'true';
  const pos = position();
  $('loop').setAttribute('aria-pressed', loop);
  if (source) seek(pos);
});
$('original').addEventListener('click', () => switchMode(mode === 'original' ? 'live' : 'original'));
$('volume').addEventListener('input', event => {
  gain?.gain.setTargetAtTime(Number(event.target.value) / 100, context.currentTime, 0.015);
});
$('reset').addEventListener('click', () => applyPreset([48000, 16, 20, 20000, 0, 0, 0, 100], false, 'wav'));
$('mono').addEventListener('change', settingsChanged);
$('codec').addEventListener('change', () => configureRate($('codec').value === 'amr' ? 12.2 : 16));
$('bitrate').addEventListener('input', settingsChanged);
$('encoded').addEventListener('click', () => encode(true));
$('download').addEventListener('click', () => encode(false));
window.addEventListener('keydown', event => {
  if (!track || event.target !== document.body || event.repeat) return;
  if (event.code === 'Space') {
    event.preventDefault();
    $('play').click();
  }
  if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
    event.preventDefault();
    seek(position() + (event.code === 'ArrowLeft' ? -5 : 5));
  }
});

$('language').addEventListener('change', event => {
  if (!languageReady) return;
  setLanguage(event.target.value);
  try { localStorage.setItem('sound-lower-language', language); } catch { /* Storage is optional. */ }
});

try {
  const response = await fetch('/translations.json');
  if (!response.ok) throw new Error('Translations request failed.');
  catalogs = await response.json();
  languageReady = true;
  let savedLanguage;
  try { savedLanguage = localStorage.getItem('sound-lower-language'); } catch { /* Storage is optional. */ }
  setLanguage(savedLanguage);
} catch (error) {
  console.error(error);
  $('language').disabled = true;
  $('status').textContent = 'Could not load the translations. Restart the server and reload this page.';
  $('status').dataset.error = true;
}

if (languageReady) {
  applyPreset(...presets[0].slice(1));
  requestAnimationFrame(draw);
  library().catch(error => showError(error, 'libraryError'));
}

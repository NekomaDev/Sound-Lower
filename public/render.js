import { Degrade } from './processor.js';

function renderWave(channels, outputChannels, config, sampleRate) {
  const originalLength = channels[0].length;
  const speed = (config.speed ?? 100) / 100;
  const length = Math.ceil(originalLength / speed);
  const frameSize = outputChannels * 2;
  const sampleBytes = length * frameSize;
  const wav = new DataView(new ArrayBuffer(44 + sampleBytes));
  wav.setUint32(0, 0x52494646);
  wav.setUint32(4, sampleBytes + 36, true);
  wav.setUint32(8, 0x57415645);
  wav.setUint32(12, 0x666d7420);
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, outputChannels, true);
  wav.setUint32(24, sampleRate, true);
  wav.setUint32(28, sampleRate * frameSize, true);
  wav.setUint16(32, frameSize, true);
  wav.setUint16(34, 16, true);
  wav.setUint32(36, 0x64617461);
  wav.setUint32(40, sampleBytes, true);
  const effect = new Degrade(config, sampleRate);
  const blockSize = 16384;
  const output = Array.from({ length: outputChannels }, () => new Float32Array(blockSize));
  const resampled = channels.map(() => new Float32Array(blockSize));
  let byte = 44;
  for (let start = 0; start < length; start += blockSize) {
    const end = Math.min(start + blockSize, length);
    const sampleCount = end - start;
    let input = channels.map(channel => channel.subarray(start, end));
    if (speed !== 1) {
      for (let i = 0; i < sampleCount; i++) {
        const position = (start + i) * speed;
        const floor = Math.min(Math.floor(position), originalLength - 1);
        const next = Math.min(floor + 1, originalLength - 1);
        const fraction = position - floor;
        for (let channel = 0; channel < channels.length; channel++) {
          const samples = channels[channel];
          resampled[channel][i] = samples[floor] + (samples[next] - samples[floor]) * fraction;
        }
      }
      input = resampled.map(channel => channel.subarray(0, sampleCount));
    }
    effect.process(input, output);
    for (let i = 0; i < end - start; i++) {
      for (const channel of output) {
        const value = Math.max(-1, Math.min(1, channel[i]));
        wav.setInt16(byte, Math.round(value * (value < 0 ? 32768 : 32767)), true);
        byte += 2;
      }
    }
  }
  return new Blob([wav.buffer], { type: 'audio/wav' });
}

self.onmessage = ({ data }) => {
  try {
    const { channels, outputChannels, config, sampleRate } = data;
    self.postMessage({ wav: renderWave(channels, outputChannels, config, sampleRate) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};

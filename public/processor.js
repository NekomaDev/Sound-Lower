export class Degrade {
  constructor(settings, sampleRate) {
    this.settings = settings;
    this.sampleRate = sampleRate;
    this.reset();
  }

  reset() {
    this.phase = 1;
    this.held = [0, 0];
    this.low = [0, 0];
    this.high = [0, 0];
    this.noiseSeed = 1234567;
    this.dropFrames = 0;
    this.bassState = [[0, 0], [0, 0]];
  }

  bassCoefficients() {
    const { bass, bassHz } = this.settings;
    if (bass === this.bassGain && bassHz === this.bassFrequency) return this.shelf;
    this.bassGain = bass;
    this.bassFrequency = bassHz;
    if (!bass) {
      this.bassState = [[0, 0], [0, 0]];
      this.shelf = null;
      return this.shelf;
    }

    // RBJ low-shelf biquad with a shelf slope of 1.
    const a = 10 ** (bass / 40);
    const omega = 2 * Math.PI * bassHz / this.sampleRate;
    const cosine = Math.cos(omega);
    const edge = Math.SQRT2 * Math.sqrt(a) * Math.sin(omega);
    const sum = a + 1;
    const diff = a - 1;
    const a0 = sum + diff * cosine + edge;
    this.shelf = {
      b0: a * (sum - diff * cosine + edge) / a0,
      b1: 2 * a * (diff - sum * cosine) / a0,
      b2: a * (sum - diff * cosine - edge) / a0,
      a1: -2 * (diff + sum * cosine) / a0,
      a2: (sum + diff * cosine - edge) / a0
    };
    return this.shelf;
  }

  random() {
    this.noiseSeed = (Math.imul(this.noiseSeed, 1664525) + 1013904223) >>> 0;
    return this.noiseSeed / 4294967296;
  }

  process(input, output) {
    if (!input.length) return;
    const sampleRate = this.sampleRate;
    const { hz, bits, hp, lp, drive, noise, dropout, mono, mix, codecCutoff } = this.settings;
    const increment = Math.min(1, hz / sampleRate);
    const levels = 2 ** (bits - 1);
    const gain = 10 ** (drive / 20);
    const wet = mix / 100;
    const noiseLevel = (noise / 100) ** 2 * 0.3;
    const lowAlpha = 1 - Math.exp(-2 * Math.PI * Math.min(lp, codecCutoff || 24000) / sampleRate);
    const highAlpha = 1 - Math.exp(-2 * Math.PI * hp / sampleRate);
    const bypassLow = lp >= 20000 && !codecCutoff;
    const shelf = this.bassCoefficients();
    const left = input[0];
    const right = input[1] || left;

    for (let i = 0; i < left.length; i++) {
      const sampleNow = this.phase >= 1;
      if (sampleNow) this.phase -= 1;
      this.phase += increment;
      if (this.dropFrames <= 0 && dropout && this.random() < dropout * 0.13 / sampleRate) {
        this.dropFrames = Math.round(sampleRate * (0.025 + this.random() * 0.1));
      }
      const packetGain = this.dropFrames > 0 ? 0 : 1;
      if (this.dropFrames > 0) this.dropFrames--;
      const noiseSample = noiseLevel ? (this.random() * 2 - 1) * noiseLevel : 0;

      for (let channel = 0; channel < output.length; channel++) {
        const dry = channel === 0 ? left[i] : right[i];
        const original = mono ? (left[i] + right[i]) * 0.5 : dry;
        this.high[channel] += highAlpha * (original - this.high[channel]);
        const highPassed = hp > 20 ? original - this.high[channel] : original;
        this.low[channel] += lowAlpha * (highPassed - this.low[channel]);
        const signal = bypassLow ? highPassed : this.low[channel];
        if (sampleNow) {
          const clipped = Math.max(-1, Math.min(1, signal * gain));
          if (bits === 16) this.held[channel] = clipped;
          else if (bits === 1) this.held[channel] = Math.sign(clipped);
          else this.held[channel] = Math.min(levels - 1, Math.round(clipped * levels)) / levels;
        }
        const degraded = Math.max(-1, Math.min(1, this.held[channel] + noiseSample)) * packetGain;
        const mixed = original + (degraded - original) * wet;
        if (shelf) {
          const state = this.bassState[channel];
          const boosted = shelf.b0 * mixed + state[0];
          state[0] = shelf.b1 * mixed - shelf.a1 * boosted + state[1];
          state[1] = shelf.b2 * mixed - shelf.a2 * boosted;
          output[channel][i] = Math.max(-1, Math.min(1, boosted));
        } else {
          output[channel][i] = mixed;
        }
      }
    }
  }
}

if (typeof registerProcessor === 'function') {
  class DegradeProcessor extends AudioWorkletProcessor {
    constructor(options) {
      super();
      this.effect = new Degrade(options.processorOptions, sampleRate);
      this.port.onmessage = event => {
        if (event.data === 'reset') this.effect.reset();
        else this.effect.settings = event.data;
      };
    }

    process([input], [output]) {
      this.effect.process(input, output);
      return true;
    }
  }
  registerProcessor('degrade', DegradeProcessor);
}

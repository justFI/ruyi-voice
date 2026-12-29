// The renderer sends 20 ms mono PCM16 blocks at the provider’s native rate.
function wave(data, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write("RIFF");
  h.writeUInt32LE(data.length + 36, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return "data:audio/wav;base64," + Buffer.concat([h, data]).toString("base64");
}
function rms(data) {
  if (!data.length) return 0;
  let power = 0;
  for (let i = 0; i < data.length; i += 2) power += data.readInt16LE(i) ** 2;
  return Math.sqrt(power / (data.length / 2));
}
function isLoud(data) {
  return rms(data) > 380;
}
class Speech {
  constructor(start, submit, prepare, rate = 24000) {
    this.rate = rate;
    this.pauseBlocks = 18;
    this.prepare = prepare;
    this.start = start;
    this.submit = submit;
    this.stats = {
      packets: 0,
      loudPackets: 0,
      maxRms: 0,
      lastRms: 0,
      segments: 0,
    };
    this.reset();
  }
  reset() {
    this.parts = [];
    this.loud = 0;
    this.quiet = 0;
    this.active = false;
  }
  push(bytes) {
    const data = Buffer.from(bytes);
    if (!data.length || data.length % 2 !== 0) return;
    if (data.length !== this.rate / 25) {
      if (data.length < 160 || data.length > 9600) return;
      this.rate = data.length * 25;
    }
    const level = rms(data);
    this.stats.packets++;
    this.stats.lastRms = Math.round(level);
    if (level > this.stats.maxRms) this.stats.maxRms = Math.round(level);
    const loud = level > 380;
    if (loud) this.stats.loudPackets++;
    this.parts.push(data);
    if (!this.active) {
      if (this.parts.length > 14) this.parts.shift();
      this.loud = loud ? this.loud + 1 : 0;
      if (this.loud >= 4) {
        const prefix = this.parts;
        this.start();
        this.parts = prefix;
        this.active = true;
      }
    } else {
      this.quiet = loud ? 0 : this.quiet + 1;
      // Hide the bar while waiting for the end of speech. The screenshot itself
      // is still acquired at submission so a resumed sentence gets a fresh view.
      if (this.quiet === this.pauseBlocks - 7) this.prepare?.();
      if (this.quiet >= this.pauseBlocks || this.parts.length >= 1500) {
        const audio = wave(Buffer.concat(this.parts), this.rate);
        this.stats.segments++;
        this.reset();
        this.submit(audio);
      }
    }
  }
}
module.exports = { Speech, wave, isLoud, rms };

import assert from "node:assert/strict";
import { test } from "node:test";
import { PcmResampler } from "../web-port/shared/pcmResampler.ts";

for (const rate of [8000, 16000, 24000, 44100, 48000]) {
  test(`PCM ${rate} Hz: capture blocks and tail preserve a 1 kHz tone`, (t) => {
    const input = Float32Array.from(
      { length: rate },
      (_, i) => 0.5 * Math.sin((2 * Math.PI * 1000 * i) / rate),
    );
    const whole = new PcmResampler(rate);
    const output = whole.push(input);
    const tail = whole.flush();
    assert.ok(Math.abs(output.length - 16000) <= 1);
    assert.equal(tail.length > 0, rate > 16000);
    if (rate === 16000) assert.deepEqual(output, input);

    const stream = new PcmResampler(rate);
    const blocks: number[] = [];
    for (let i = 0; i < rate; i += 128) {
      stream.pushInto(input.subarray(i, i + 128), (samples, count) => {
        blocks.push(...samples.subarray(0, count));
      });
    }
    assert.deepEqual(Float32Array.from(blocks), output);
    assert.deepEqual(stream.flush(), tail);
    if (rate <= 16000) return;

    // Fit amplitude and phase over an integral number of cycles, away from filter transients.
    const tone = output.subarray(800, 15200);
    const phase = (i: number) => (2 * Math.PI * i) / 16;
    const project = (wave: (x: number) => number) =>
      (2 / tone.length) * tone.reduce((sum, x, i) => sum + x * wave(phase(i)), 0);
    const a = project(Math.sin);
    const b = project(Math.cos);
    const residual = tone.reduce(
      (sum, x, i) => sum + (x - a * Math.sin(phase(i)) - b * Math.cos(phase(i))) ** 2,
      0,
    );
    const db = 10 * Math.log10(residual / tone.reduce((sum, x) => sum + x * x, 0));
    t.diagnostic(`residual ${db.toFixed(2)} dB`);
    assert.ok(db < -60);
  });
}

// One Beep — mic-worklet.js: hands raw microphone samples to the page, 128 at a time.
class OneBeepRecorder extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input.length) {
      const n = input[0].length, out = new Float32Array(n);
      for (const ch of input) for (let i = 0; i < n; i++) out[i] += ch[i] / input.length;
      this.port.postMessage(out, [out.buffer]);
    }
    return true;
  }
}
registerProcessor('one-beep-recorder', OneBeepRecorder);

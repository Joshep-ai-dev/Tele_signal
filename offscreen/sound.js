// Alert sounds, played from the hidden offscreen page so they work with every window closed.
// Generated with Web Audio: no sound files needed.
(() => {
  let ctx = null, loop = null, loopUntil = 0;

  const SOUNDS = {
    signal: [[880, 0], [1175, 0.16], [1568, 0.32]],          // rising chime: new signal
    placed: [[1046, 0], [1568, 0.12]],                         // short up: order placed
    failed: [[392, 0], [262, 0.22]]                            // low down: order failed
  };

  function play(kind, volume) {
    ctx = ctx || new AudioContext();
    if (ctx.state === 'suspended') ctx.resume();
    const v = Math.max(0.01, Math.min(1, Number(volume) / 100 || 0.8));
    const t0 = ctx.currentTime + 0.02;
    for (const [freq, at] of SOUNDS[kind] || SOUNDS.signal) {
      for (const [mult, part] of [[1, 1], [2, 0.25]]) {             // tone + soft overtone
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine';
        o.frequency.value = freq * mult;
        const t = t0 + at;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.5 * v * part, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
        o.connect(g).connect(ctx.destination);
        o.start(t);
        o.stop(t + 0.65);
      }
    }
  }

  function stop() { clearInterval(loop); loop = null; }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.target !== 'offscreen-sound') return;
    if (msg.cmd === 'play') {
      play(msg.kind, msg.volume);
      if (msg.repeat) {
        stop();
        loopUntil = Date.now() + (Number(msg.repeatForMs) || 600e3);
        loop = setInterval(() => {
          if (Date.now() > loopUntil) return stop();
          play(msg.kind, msg.volume);
        }, Number(msg.everyMs) || 6000);
      }
    } else if (msg.cmd === 'stop') {
      stop();
    }
    sendResponse({ ok: true, repeating: !!loop, audio: ctx ? ctx.state : 'none' });
  });
})();

/** Dos pitidos cortos con Web Audio, sin archivo. */
export function pitar(ctx: AudioContext) {
  const t0 = ctx.currentTime;
  [880, 1175].forEach((f, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = f;
    const ini = t0 + i * 0.18;
    gain.gain.setValueAtTime(0.0001, ini);
    gain.gain.exponentialRampToValueAtTime(0.3, ini + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ini + 0.15);
    osc.connect(gain).connect(ctx.destination);
    osc.start(ini);
    osc.stop(ini + 0.16);
  });
}

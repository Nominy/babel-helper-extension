/**
 * A short, quiet two-note chime (A5 then E6, sine, about 0.4 s) made with Web Audio, so no file
 * ships with Helper. The page's autoplay policy applies: on a page Chrome lets play sound (Babel's
 * task pages usually are, they play audio) it sounds; otherwise the context stays suspended and
 * nothing is heard.
 */
const NOTES = [880, 1318.5];
const NOTE_GAP_S = 0.11;
const PEAK_GAIN = 0.05;
const DECAY_S = 0.35;

let context: AudioContext | null = null;

export function playReadyChime(): void {
  context ??= new AudioContext();
  const audio = context;
  if (audio.state === 'suspended') void audio.resume().catch(() => undefined);
  const start = audio.currentTime + 0.02;
  NOTES.forEach((frequency, index) => {
    const at = start + index * NOTE_GAP_S;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(PEAK_GAIN, at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + DECAY_S);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(at);
    oscillator.stop(at + DECAY_S + 0.02);
  });
}

/**
 * The alert sound (private build only). A service worker cannot play audio, so the watcher
 * opens this offscreen document for it. Made with Web Audio, no file ships: three rising
 * three-note bursts, far louder than the ready chime, about two seconds in all.
 */
import { WATCH_SOUND_MESSAGE } from './core';

declare const chrome: {
  runtime: { onMessage: { addListener(listener: (message: unknown, sender: unknown, respond: (response: unknown) => void) => boolean | undefined): void } };
};

const NOTES = [880, 1174.7, 1568];
const NOTE_S = 0.14;
const BURST_GAP_S = 0.28;
const BURSTS = 3;
const PEAK_GAIN = 0.4;

let context: AudioContext | null = null;

async function playAlert(): Promise<void> {
  context ??= new AudioContext();
  const audio = context;
  if (audio.state !== 'running') await audio.resume();
  if (audio.state !== 'running') throw new Error(`Chrome kept the audio ${audio.state}.`);
  const start = audio.currentTime + 0.03;
  for (let burst = 0; burst < BURSTS; burst++) {
    NOTES.forEach((frequency, index) => {
      const at = start + burst * (NOTES.length * NOTE_S + BURST_GAP_S) + index * NOTE_S;
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = 'triangle';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(PEAK_GAIN, at + 0.01);
      gain.gain.setValueAtTime(PEAK_GAIN, at + NOTE_S - 0.03);
      gain.gain.linearRampToValueAtTime(0, at + NOTE_S);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(at);
      oscillator.stop(at + NOTE_S + 0.01);
    });
  }
}

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  if (!message || typeof message !== 'object' || !('type' in message) || message.type !== WATCH_SOUND_MESSAGE) return;
  void playAlert().then(
    () => respond({ ok: true }),
    (error: unknown) => respond({ ok: false, error: error instanceof Error ? error.message : String(error) })
  );
  return true;
});

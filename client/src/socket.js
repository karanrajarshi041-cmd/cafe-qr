import { io } from 'socket.io-client';
import { getToken } from './api';

let socket = null;

export function getSocket() {
  if (socket) return socket;
  socket = io({ auth: { token: getToken() }, transports: ['websocket', 'polling'], reconnection: true });
  return socket;
}

export function refreshSocketAuth() {
  if (socket) socket.auth = { token: getToken() };
}

/** Simple WebAudio notification beep (no assets required). */
let audioCtx = null;
export function beep(kind = 'new') {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const patterns = {
      new: [[880, 0, 0.12], [1174, 0.15, 0.18]],
      ready: [[660, 0, 0.1], [880, 0.12, 0.1], [1100, 0.24, 0.16]],
      alert: [[520, 0, 0.14], [520, 0.2, 0.14]],
    };
    const seq = patterns[kind] || patterns.new;
    for (const [freq, delay, dur] of seq) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine'; osc.frequency.value = freq;
      const t0 = audioCtx.currentTime + delay;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(0.22, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain); gain.connect(audioCtx.destination);
      osc.start(t0); osc.stop(t0 + dur + 0.05);
    }
  } catch { /* audio blocked until user gesture */ }
}

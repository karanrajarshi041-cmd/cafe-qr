import { io } from 'socket.io-client';
import { getToken } from './api';

let socket = null;

export function getSocket() {
  if (socket) return socket;
  socket = io({ auth: { token: getToken() }, transports: ['websocket', 'polling'], reconnection: true });
  return socket;
}

/**
 * The server reads `auth` only during the handshake, but the socket singleton
 * is created on page load — before anyone signs in. Updating the token alone
 * would leave the live connection anonymous: it would never join the 'staff'
 * room and the KDS would lose every realtime notification.
 *
 * So after a login / logout / account switch: keep the handshake token fresh
 * for future (re)connects AND authenticate the live connection via the
 * server's 'authenticate' event. If the socket is offline the emit is
 * buffered and applied on connect; if the handshake already carried the new
 * token the extra authenticate is idempotent.
 */
export function refreshSocketAuth() {
  const token = getToken();
  if (!socket || (socket.auth && socket.auth.token === token)) return;
  socket.auth = { token };
  socket.emit('authenticate', token);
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

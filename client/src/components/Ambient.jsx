import React from 'react';

/**
 * Ambient light — a fixed, pointer-transparent layer of warm café glow.
 * Three blurred orbs (gold / warm brown / soft rose) drift very slowly
 * behind all content, plus a gentle vignette so edges stay calm.
 * Static under prefers-reduced-motion (see index.css).
 */
export default function AmbientBackground() {
  return (
    <div className="ambient-bg" aria-hidden="true">
      <div className="ambient-orb ambient-orb-gold animate-ambient-drift"
        style={{ width: 480, height: 480, top: '-12%', right: '-8%' }} />
      <div className="ambient-orb ambient-orb-warm animate-ambient-drift animate-ambient-pulse"
        style={{ width: 560, height: 560, bottom: '-18%', left: '-10%', animationDelay: '-8s' }} />
      <div className="ambient-orb ambient-orb-rose animate-ambient-drift"
        style={{ width: 360, height: 360, top: '38%', left: '42%', animationDelay: '-16s', opacity: 0.7 }} />
      <div className="ambient-vignette" />
    </div>
  );
}

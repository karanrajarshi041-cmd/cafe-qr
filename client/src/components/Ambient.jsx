import React from 'react';

/**
 * Ambient light — a fixed, pointer-transparent layer behind all content.
 * Bottom layer is the café banner (2026 board), veiled into the warm cream
 * wash you see on Orders/KDS (see .cafe-banner-wash in index.css) so it
 * sits site-wide — admin, login and customer QR menu — without ever
 * fighting the text. Above it, three blurred orbs (gold / warm brown /
 * soft rose) drift very slowly, plus a gentle vignette.
 * Static under prefers-reduced-motion (see index.css).
 */
export default function AmbientBackground() {
  return (
    <div className="ambient-bg" aria-hidden="true">
      {/* Site-wide café banner, softened into the cream background */}
      <div className="cafe-banner">
        <picture>
          <source srcSet="/cafe-banner.webp" type="image/webp" />
          <img src="/cafe-banner.jpg" alt="" decoding="async" />
        </picture>
        <div className="cafe-banner-wash" />
      </div>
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

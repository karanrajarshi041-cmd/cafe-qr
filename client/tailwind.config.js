/**
 * Café QR — Design System
 * ---------------------------------------------------------------------------
 * 1 · Visual hierarchy  → 4 type levels (display / title / body / caption)
 *                          + 3 color levels (primary 100% / secondary 70% / tertiary 50%)
 * 2 · 8-point grid      → every layout spacing is a multiple of 8px:
 *                          0 · 8 · 16 · 24 · 32 · 40 · 48 · 64  (Tailwind: 0,2,4,6,8,10,12,16)
 *                          Micro-exception: 4px (p-1 / py-1) only inside badges & chips.
 * 3 · 4 font sizes      → caption 12 · body 14 · title 20 · display 32. Nothing else.
 * 4 · Layered glass     → glass-1 (subtle) / glass-2 (standard) / glass-3 (floating)
 * 5 · Ambient light     → warm café glow orbs + soft card glows (see Ambient.jsx)
 * ---------------------------------------------------------------------------
 * @type {import('tailwindcss').Config}
 */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // Reference-inspired palette: charcoal/espresso, ivory, and muted brass.
        cafe: {
          50: '#f8f6f1', 100: '#efebe5', 200: '#e3dcd3', 300: '#d0c8bd',
          400: '#a79d90', 500: '#7f7669', 600: '#655c51', 700: '#4b443b',
          800: '#342e28', 900: '#25211d', 950: '#181816',
        },
        gold: { DEFAULT: '#b77c3a', dark: '#9c652f', light: '#cca061', soft: '#e3dcd3' },
      },
      fontFamily: {
        display: ['Georgia', 'Cambria', '"Times New Roman"', 'serif'],
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
      },
      /* ---- 3 · Exactly 4 font sizes. Use text-caption / text-body / text-title / text-display only. ---- */
      fontSize: {
        caption: ['0.75rem', { lineHeight: '1.4', letterSpacing: '0.01em' }],   // 12px — labels, meta, badges
        body:    ['0.875rem', { lineHeight: '1.5' }],                            // 14px — default content
        title:   ['1.25rem', { lineHeight: '1.25', letterSpacing: '-0.01em' }],  // 20px — card / section titles
        display: ['2rem', { lineHeight: '1.1', letterSpacing: '-0.02em' }],      // 32px — page titles, hero
      },
      /* ---- 2 · 8-point grid tokens (px values shown). Prefer these for layout. ---- */
      spacing: {
        'grid-1': '8px',
        'grid-2': '16px',
        'grid-3': '24px',
        'grid-4': '32px',
        'grid-5': '40px',
        'grid-6': '48px',
        'grid-8': '64px',
      },
      /* ---- 4 · Layered glass shadows + 5 · ambient glows ---- */
      boxShadow: {
        card: '0 1px 3px rgba(24,24,22,0.08), 0 8px 24px -12px rgba(24,24,22,0.15)',
        pop: '0 20px 50px -12px rgba(24,24,22,0.35)',
        /* glass layers */
        'glass-1': '0 1px 2px rgba(24,24,22,0.06), 0 4px 16px -8px rgba(24,24,22,0.12), inset 0 1px 0 rgba(255,255,255,0.5)',
        'glass-2': '0 2px 4px rgba(24,24,22,0.08), 0 12px 32px -12px rgba(24,24,22,0.20), inset 0 1px 0 rgba(255,255,255,0.6)',
        'glass-3': '0 4px 8px rgba(24,24,22,0.10), 0 24px 64px -16px rgba(24,24,22,0.35), inset 0 1px 0 rgba(255,255,255,0.7)',
        /* ambient light glows */
        'ambient': '0 0 0 1px rgba(183,124,58,0.12), 0 8px 32px -8px rgba(183,124,58,0.25)',
        'ambient-lg': '0 0 0 1px rgba(183,124,58,0.18), 0 16px 48px -12px rgba(183,124,58,0.35)',
        'ambient-top': '0 -8px 32px -8px rgba(183,124,58,0.30)',
      },
      keyframes: {
        'fade-in': { from: { opacity: 0, transform: 'translateY(6px)' }, to: { opacity: 1, transform: 'translateY(0)' } },
        'slide-up': { from: { opacity: 0, transform: 'translateY(24px)' }, to: { opacity: 1, transform: 'translateY(0)' } },
        'slide-in-right': { from: { transform: 'translateX(100%)' }, to: { transform: 'translateX(0)' } },
        'pop-in': { from: { opacity: 0, transform: 'scale(0.95)' }, to: { opacity: 1, transform: 'scale(1)' } },
        shimmer: { '100%': { transform: 'translateX(100%)' } },
        handoff: { from: { opacity: 0, transform: 'translateY(8px) scale(.995)' }, to: { opacity: 1, transform: 'translateY(0) scale(1)' } },
        /* ambient light drift — very slow, subtle */
        'ambient-drift': {
          '0%': { transform: 'translate(0, 0) scale(1)' },
          '33%': { transform: 'translate(32px, -24px) scale(1.06)' },
          '66%': { transform: 'translate(-24px, 16px) scale(0.96)' },
          '100%': { transform: 'translate(0, 0) scale(1)' },
        },
        'ambient-pulse': {
          '0%, 100%': { opacity: '0.55' },
          '50%': { opacity: '0.85' },
        },
      },
      animation: {
        'fade-in': 'fade-in .3s ease-out',
        'slide-up': 'slide-up .35s cubic-bezier(.2,.9,.3,1.2)',
        'slide-in-right': 'slide-in-right .3s ease-out',
        'pop-in': 'pop-in .2s ease-out',
        shimmer: 'shimmer 1.6s infinite',
        handoff: 'handoff .35s cubic-bezier(.2,.9,.3,1) both',
        'ambient-drift': 'ambient-drift 24s ease-in-out infinite',
        'ambient-pulse': 'ambient-pulse 8s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};

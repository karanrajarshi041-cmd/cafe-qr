/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        cafe: {
          50: '#faf6f0', 100: '#f3ead9', 200: '#e7d5b5', 300: '#d9b988',
          400: '#cb9a5c', 500: '#c1853f', 600: '#b47133', 700: '#965a2c',
          800: '#7c4a21', 900: '#653d1d', 950: '#3b2314',
        },
        gold: { DEFAULT: '#d99b2f', soft: '#f5e0b3' },
      },
      fontFamily: {
        display: ['Georgia', 'Cambria', '"Times New Roman"', 'serif'],
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
      },
      boxShadow: {
        card: '0 1px 3px rgba(59,35,20,0.08), 0 8px 24px -12px rgba(59,35,20,0.15)',
        pop: '0 20px 50px -12px rgba(59,35,20,0.35)',
      },
      keyframes: {
        'fade-in': { from: { opacity: 0, transform: 'translateY(6px)' }, to: { opacity: 1, transform: 'translateY(0)' } },
        'slide-up': { from: { opacity: 0, transform: 'translateY(24px)' }, to: { opacity: 1, transform: 'translateY(0)' } },
        'slide-in-right': { from: { transform: 'translateX(100%)' }, to: { transform: 'translateX(0)' } },
        'pop-in': { from: { opacity: 0, transform: 'scale(0.95)' }, to: { opacity: 1, transform: 'scale(1)' } },
        shimmer: { '100%': { transform: 'translateX(100%)' } },
        handoff: { from: { opacity: 0, transform: 'translateY(8px) scale(.995)' }, to: { opacity: 1, transform: 'translateY(0) scale(1)' } },
      },
      animation: {
        'fade-in': 'fade-in .3s ease-out',
        'slide-up': 'slide-up .35s cubic-bezier(.2,.9,.3,1.2)',
        'slide-in-right': 'slide-in-right .3s ease-out',
        'pop-in': 'pop-in .2s ease-out',
        shimmer: 'shimmer 1.6s infinite',
        handoff: 'handoff .35s cubic-bezier(.2,.9,.3,1) both',
      },
    },
  },
  plugins: [],
};

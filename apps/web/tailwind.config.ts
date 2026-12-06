import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['JetBrains Mono', 'Berkeley Mono', 'ui-monospace', 'monospace'],
      },
      colors: {
        op: {
          primary: '#000000',
          secondary: '#111111',
          surface: '#FFFFFF',
          bg: '#F7F8F8',
          border: '#E5E7EB',
          text: '#111827',
          muted: '#6B7280',
          teal: '#072C2C',
          success: '#16A34A',
          warning: '#D97706',
          danger: '#DC2626',
          info: '#2563EB',
        },
      },
    },
  },
  plugins: [],
};

export default config;

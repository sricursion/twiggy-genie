import type { Metadata, Viewport } from 'next';
import { Hind } from 'next/font/google';
import type { ReactNode } from 'react';
import './globals.css';

// Hind covers Latin and Devanagari, so Hindi replies look right too.
const hind = Hind({ subsets: ['latin', 'devanagari'], weight: ['400', '500', '600'], display: 'swap' });

export const metadata: Metadata = {
  title: 'Twiggy Genie',
  description: 'Order food by chatting, or connect your own AI assistant to Twiggy over MCP.',
};
export const viewport: Viewport = { themeColor: '#ffffff' };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className={hind.className}>{children}</body>
    </html>
  );
}

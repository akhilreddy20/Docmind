import type { Metadata, Viewport } from 'next';
import WebVitals from '@/components/WebVitals';
import './globals.css';

export const metadata: Metadata = {
  title: 'DocuMind',
  description: 'Ask questions across your documents with retrieval-augmented generation.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f7f7f5' },
    { media: '(prefers-color-scheme: dark)', color: '#131313' },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <WebVitals />
        {children}
      </body>
    </html>
  );
}

import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import Script from 'next/script';
import { Familjen_Grotesk, Geist_Mono } from 'next/font/google';
import { ToastProvider, themeScript } from '@x1991/ui';
import { PostHogProvider } from '@/components/posthog-provider';
import { HOME_TITLE, SITE } from '@/lib/site';
import { staleBuildRecoveryScript } from '@/server/build-skew';
import './globals.css';

const familjen = Familjen_Grotesk({
  subsets: ['latin'],
  variable: '--font-familjen',
  display: 'swap',
});

const geistMono = Geist_Mono({
  subsets: ['latin'],
  variable: '--font-geist-mono',
  display: 'swap',
});

// Defaults for pages without their own metadata (sign-in, the workspace, 404s).
// Public pages set their own title, description, canonical URL and share image
// from lib/seo.ts. No canonical here: it would be inherited by every page.
export const metadata: Metadata = {
  metadataBase: new URL(SITE.url),
  title: { default: HOME_TITLE, template: `%s — ${SITE.name}` },
  description: SITE.description,
  applicationName: SITE.name,
  authors: [{ name: SITE.company, url: SITE.companyUrl }],
  openGraph: {
    type: 'website',
    siteName: SITE.name,
    locale: 'en_US',
    title: HOME_TITLE,
    description: SITE.description,
    url: SITE.url,
  },
  twitter: { card: 'summary_large_image', title: HOME_TITLE, description: SITE.description },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#fbfaf7' },
    { media: '(prefers-color-scheme: dark)', color: '#0b0b0c' },
  ],
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${familjen.variable} ${geistMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <script dangerouslySetInnerHTML={{ __html: staleBuildRecoveryScript }} />
      </head>
      <body>
        <PostHogProvider>
          <ToastProvider>{children}</ToastProvider>
        </PostHogProvider>
        {/* Cloudflare Web Analytics */}
        <Script
          src="https://static.cloudflareinsights.com/beacon.min.js"
          data-cf-beacon='{"token": "9eb8b6349a6d437eaa1a13661fef5f28"}'
          strategy="afterInteractive"
        />
      </body>
    </html>
  );
}

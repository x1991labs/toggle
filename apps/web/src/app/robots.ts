import type { MetadataRoute } from 'next';
import { SITE } from '@/lib/site';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/demo', '/docs', '/pricing', '/guides', '/compare', '/setup.md', '/SKILL.md', '/llms.txt', '/llms-full.txt'],
        disallow: ['/app', '/api'],
      },
    ],
    sitemap: `${SITE.url}/sitemap.xml`,
  };
}

import { OG_SIZE, renderShareImage } from '@/lib/og-image';
import { getPublicPage, HOME_TITLE } from '@/lib/seo';

// The default share image, used by the home page and any page without its own.
export const alt = HOME_TITLE;
export const size = OG_SIZE;
export const contentType = 'image/png';

export default async function Image() {
  const home = getPublicPage('/');
  return renderShareImage({ heading: home.heading });
}

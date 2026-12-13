import siteData from '../content/site.json';

export const site = {
  ...siteData,
  nav: [
    { label: '首页', href: '/' },
    { label: '博客', href: '/blog/' },
    { label: '作品集', href: '/portfolio/' },
    { label: '关于我', href: '/about/' },
  ],
};


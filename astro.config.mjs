import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import localAdminPlugin from './src/utils/localAdminPlugin';

export default defineConfig({
  site: 'https://zwiley.github.io',
  output: 'static',
  build: { inlineStylesheets: 'always' },
  prefetch: { prefetchAll: true, defaultStrategy: 'viewport' },
  integrations: [
    sitemap({ filter: (page) => !/^\/admin(?:\/|$)/.test(new URL(page).pathname) }),
  ],
  vite: { plugins: [localAdminPlugin()] },
  markdown: {
    shikiConfig: {
      themes: { light: 'github-light', dark: 'github-dark' },
      defaultColor: false,
      transformers: [
        {
          pre(node) {
            node.properties['data-language'] = this.options.lang;
          },
        },
      ],
    },
  },
});


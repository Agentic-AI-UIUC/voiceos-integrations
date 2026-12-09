const path = require('node:path');
const glob = require('fast-glob');

const integrationsPath = path.resolve(__dirname, '../integrations');
const include = ['*/docs/**/*.md'];
// Docusaurus requires at least one document per active docs plugin.
const hasIntegrations = glob.sync(include, {cwd: integrationsPath}).length > 0;

module.exports = {
  title: 'VoiceOS integration docs',
  url: 'http://localhost:3000',
  baseUrl: '/',
  onBrokenLinks: 'warn',
  markdown: {hooks: {onBrokenMarkdownLinks: 'warn'}},
  presets: [
    ['classic', {
      docs: {path: '../docs', routeBasePath: '/', sidebarPath: './sidebars.js'},
      blog: false,
      pages: false,
    }],
  ],
  plugins: hasIntegrations ? [
    ['@docusaurus/plugin-content-docs', {
      id: 'integrations',
      path: integrationsPath,
      include,
      routeBasePath: 'integrations',
      sidebarPath: './integrationsSidebar.js',
    }],
  ] : [],
  themeConfig: {
    navbar: {
      title: 'VoiceOS integration docs',
      items: hasIntegrations ? [{to: '/integrations', label: 'Integrations'}] : [],
    },
  },
};

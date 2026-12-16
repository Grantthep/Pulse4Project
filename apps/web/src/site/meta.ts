/** Title and description for every public page; used by the client and by the prerender script. */
export interface PageMeta {
  path: string;
  title: string;
  description: string;
  /** Excluded from the sitemap and marked noindex (legal drafts until reviewed). */
  noindex?: boolean;
}

export const SITE_NAME = 'CloudPulse';
export const REPO_URL = 'https://github.com/Grantthep/Pulse4Project';

export const PAGES: PageMeta[] = [
  {
    path: '/',
    title: 'CloudPulse: uptime and server monitoring for small teams',
    description:
      'Website, API and heartbeat checks, server metrics, incidents, Discord and Telegram alerts, and public status pages. Free during the beta.',
  },
  {
    path: '/features',
    title: 'Features | CloudPulse',
    description:
      'HTTP, keyword and heartbeat checks, a lightweight Go server agent, incidents, alerts, maintenance windows, status pages, reports and an API.',
  },
  {
    path: '/demo',
    title: 'Live preview with demo data | CloudPulse',
    description:
      'Click through a CloudPulse status page and dashboard preview built from clearly labelled demo data.',
  },
  {
    path: '/pricing',
    title: 'Pricing | CloudPulse',
    description:
      'CloudPulse is free during the beta, with published limits and no payment details.',
  },
  {
    path: '/about',
    title: 'About | CloudPulse',
    description: 'Why CloudPulse exists and how it runs on free infrastructure.',
  },
  {
    path: '/docs',
    title: 'Documentation | CloudPulse',
    description:
      'Get started: verify a domain, add monitors, connect alerts, install the server agent, publish a status page and use the API.',
  },
  {
    path: '/faq',
    title: 'FAQ | CloudPulse',
    description: 'Answers about limits, data retention, privacy, alerts, the agent and the beta.',
  },
  {
    path: '/contact',
    title: 'Contact | CloudPulse',
    description: 'Report a bug, ask a question or request beta access.',
  },
  {
    path: '/legal/terms',
    title: 'Terms of service (draft) | CloudPulse',
    description: 'Draft terms of service for the CloudPulse beta.',
    noindex: true,
  },
  {
    path: '/legal/privacy',
    title: 'Privacy policy (draft) | CloudPulse',
    description: 'Draft privacy policy for the CloudPulse beta.',
    noindex: true,
  },
];

export function metaFor(path: string): PageMeta {
  return PAGES.find((p) => p.path === path) ?? PAGES[0]!;
}

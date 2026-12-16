import type { PublicStatus } from '@cloudpulse/shared';
import {
  Activity,
  BellRing,
  CalendarClock,
  FileBarChart,
  Globe2,
  HeartPulse,
  KeyRound,
  Server,
  ShieldCheck,
  Siren,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';
import { Link } from 'react-router';
import { PublicStatusView } from '../components/PublicStatusView';
import { PageHeader, Prose, SiteLayout } from './SiteLayout';
import { REPO_URL } from './meta';

const FEATURES: { icon: LucideIcon; title: string; body: string }[] = [
  {
    icon: Activity,
    title: 'Website and API checks',
    body: 'HTTP checks with expected status codes and keyword matching, every 5 minutes, on domains you have verified.',
  },
  {
    icon: HeartPulse,
    title: 'Heartbeat monitors',
    body: 'Cron jobs and backups ping a private URL. If a ping is late, you hear about it.',
  },
  {
    icon: Server,
    title: 'Server agent',
    body: 'A single Go binary for Linux and Windows reports CPU, memory, disk and load, using about 7 MB of memory in our test.',
  },
  {
    icon: Siren,
    title: 'Incidents',
    body: 'Automatic incidents with a timeline, acknowledgement, assignee, notes and postmortems.',
  },
  {
    icon: BellRing,
    title: 'Discord and Telegram alerts',
    body: 'Alerts with cooldown and retry, so one outage is one message, not fifty.',
  },
  {
    icon: CalendarClock,
    title: 'Maintenance windows',
    body: 'Planned work does not page anyone, and your status page shows it as maintenance.',
  },
  {
    icon: Globe2,
    title: 'Public status pages',
    body: 'Choose which monitors to show and what to call them. URLs, hosts and errors never appear.',
  },
  {
    icon: FileBarChart,
    title: 'Monthly reports',
    body: 'Uptime, failed checks, response time and downtime per monitor, with CSV export.',
  },
  {
    icon: KeyRound,
    title: 'REST API',
    body: 'Scoped API keys and an OpenAPI description for automation.',
  },
  {
    icon: ShieldCheck,
    title: 'Tenant isolation',
    body: 'Row-level security on every table, tested for cross-organization access in CI.',
  },
  {
    icon: Sparkles,
    title: 'Optional local AI',
    body: 'Explain an incident with a model on your own computer. Off by default; secrets are removed before anything is sent.',
  },
];

function CTA() {
  return (
    <div className="flex flex-wrap justify-center gap-3">
      <Link
        to="/sign-up"
        className="rounded-md bg-accent px-4 py-2 font-medium text-accent-fg hover:opacity-90"
      >
        Join the free beta
      </Link>
      <Link to="/demo" className="rounded-md border border-border px-4 py-2 font-medium">
        See the demo
      </Link>
    </div>
  );
}

export function LandingPage() {
  return (
    <SiteLayout>
      <section className="mx-auto max-w-4xl px-4 pb-12 pt-16 text-center">
        <p className="mb-4 inline-block rounded-full border border-border px-3 py-1 text-xs text-muted">
          Free beta, limited to 20 accounts
        </p>
        <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
          Know when your site, API or server goes down
        </h1>
        <p className="mx-auto mt-4 max-w-2xl text-lg text-muted">
          CloudPulse checks your websites and APIs, watches your servers, opens an incident when
          something breaks and tells your team on Discord or Telegram. Your users get a clean status
          page.
        </p>
        <div className="mt-8">
          <CTA />
        </div>
      </section>
      <section aria-labelledby="features-h" className="mx-auto max-w-6xl px-4 pb-16">
        <h2 id="features-h" className="sr-only">
          Features
        </h2>
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.slice(0, 6).map((f) => (
            <li key={f.title} className="rounded-lg border border-border bg-surface p-5">
              <f.icon className="h-5 w-5 text-accent" aria-hidden />
              <h3 className="mt-3 font-semibold">{f.title}</h3>
              <p className="mt-1 text-sm text-muted">{f.body}</p>
            </li>
          ))}
        </ul>
        <p className="mt-6 text-center">
          <Link to="/features" className="text-accent underline">
            All features
          </Link>
        </p>
      </section>
      <section className="border-t border-border bg-surface">
        <div className="mx-auto grid max-w-6xl gap-8 px-4 py-14 md:grid-cols-3">
          {[
            ['1. Verify your domain', 'Add a DNS TXT record or a file so only you can monitor it.'],
            [
              '2. Add monitors',
              'Pick a URL, a keyword or a heartbeat. Checks start within 5 minutes.',
            ],
            ['3. Get alerts', 'Connect Discord or Telegram and publish a status page.'],
          ].map(([t, b]) => (
            <div key={t}>
              <h3 className="font-semibold">{t}</h3>
              <p className="mt-1 text-sm text-muted">{b}</p>
            </div>
          ))}
        </div>
      </section>
    </SiteLayout>
  );
}

export function FeaturesPage() {
  return (
    <SiteLayout>
      <PageHeader title="Features" intro="Everything in the beta, with its real limits." />
      <ul className="mx-auto grid max-w-6xl gap-4 px-4 pb-16 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map((f) => (
          <li key={f.title} className="rounded-lg border border-border bg-surface p-5">
            <f.icon className="h-5 w-5 text-accent" aria-hidden />
            <h2 className="mt-3 font-semibold">{f.title}</h2>
            <p className="mt-1 text-sm text-muted">{f.body}</p>
          </li>
        ))}
      </ul>
    </SiteLayout>
  );
}

/** Demo data only. Every number below is made up for the preview and labelled as such. */
export const DEMO_STATUS: PublicStatus = {
  title: 'Example Co status (demo)',
  description: 'Demo data for the CloudPulse preview. Not a real service.',
  accent_color: '#2563eb',
  status: 'degraded',
  components: [
    {
      name: 'Website',
      state: 'up',
      uptime_30d: 100,
      days: Array.from({ length: 30 }, (_, i) => ({
        date: `2026-11-${String(30 - i).padStart(2, '0')}`,
        uptime: 100,
      })),
    },
    {
      name: 'Public API',
      state: 'degraded',
      uptime_30d: 99.86,
      days: Array.from({ length: 30 }, (_, i) => ({
        date: `2026-11-${String(30 - i).padStart(2, '0')}`,
        uptime: i === 0 ? 97.9 : i === 12 ? 98 : 100,
      })),
    },
    {
      name: 'Nightly backup',
      state: 'maintenance',
      uptime_30d: 100,
      days: Array.from({ length: 30 }, (_, i) => ({
        date: `2026-11-${String(30 - i).padStart(2, '0')}`,
        uptime: 100,
      })),
    },
  ],
  incidents: [
    {
      title: 'Public API: slower responses',
      status: 'monitoring',
      started_at: '2026-11-30T09:12:00Z',
      resolved_at: null,
      updates: [
        {
          body: 'A fix is deployed and we are watching response times.',
          at: '2026-11-30T09:40:00Z',
        },
        { body: 'We are looking into slower API responses.', at: '2026-11-30T09:15:00Z' },
      ],
    },
  ],
  maintenance: [
    {
      title: 'Backup storage upgrade',
      description: 'Backups pause for up to an hour.',
      starts_at: '2026-11-30T09:30:00Z',
      ends_at: '2026-11-30T10:30:00Z',
      components: ['Nightly backup'],
    },
  ],
  generated_at: '2026-11-30T10:00:00Z',
};

const DEMO_NOW = Date.parse('2026-11-30T10:00:00Z');

export function DemoPage() {
  return (
    <SiteLayout>
      <PageHeader
        title="Preview with demo data"
        intro="This is what your visitors see on a CloudPulse status page."
      />
      <div className="mx-auto max-w-4xl px-4 pb-16">
        <p
          role="note"
          className="mb-6 rounded-md border border-degraded/40 bg-degraded/10 px-4 py-3 text-sm"
        >
          <strong>Demo data.</strong> Example Co is not a real company, and none of these numbers
          are measurements.
        </p>
        <div className="overflow-hidden rounded-lg border border-border">
          <PublicStatusView data={DEMO_STATUS} now={DEMO_NOW} headingLevel={2} />
        </div>
        <div className="mt-8 text-center">
          <CTA />
        </div>
      </div>
    </SiteLayout>
  );
}

const BETA_LIMITS: [string, string][] = [
  ['Monitors', '5'],
  ['Check interval', 'every 5 minutes'],
  ['Server agents', '1'],
  ['Team members', '5'],
  ['Status pages', '1'],
  ['API keys', '3'],
  ['Raw check results', 'kept 7 days'],
  ['Hourly history', 'kept 30 days'],
  ['Daily history and reports', 'kept 400 days'],
  ['Alerts', 'Discord and Telegram'],
];

export function PricingPage() {
  return (
    <SiteLayout>
      <PageHeader
        title="Free during the beta"
        intro="No credit card, no trial that turns into a bill. The beta has room for 20 accounts."
      />
      <div className="mx-auto max-w-md px-4 pb-16">
        <div className="rounded-lg border border-border bg-surface p-6">
          <h2 className="text-lg font-semibold">Beta</h2>
          <p className="mt-1 text-3xl font-semibold">$0</p>
          <table className="mt-4 w-full text-sm">
            <caption className="sr-only">Beta limits</caption>
            <tbody>
              {BETA_LIMITS.map(([k, v]) => (
                <tr key={k} className="border-b border-border last:border-0">
                  <th scope="row" className="py-2 text-left font-normal text-muted">
                    {k}
                  </th>
                  <td className="py-2 text-right">{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Link
            to="/sign-up"
            className="mt-6 block rounded-md bg-accent px-4 py-2 text-center font-medium text-accent-fg"
          >
            Join the free beta
          </Link>
        </div>
        <p className="mt-6 text-center text-sm text-muted">
          Paid plans may come later. They will be announced in advance, and nothing will be charged
          without you choosing a plan.
        </p>
      </div>
    </SiteLayout>
  );
}

export function AboutPage() {
  return (
    <SiteLayout>
      <PageHeader title="About CloudPulse" />
      <Prose>
        <p>
          CloudPulse is a monitoring service for developers and small teams who want to know when
          something breaks, without a large monitoring bill.
        </p>
        <p>
          It is built to run on free infrastructure: Cloudflare Pages and Workers for the website,
          API and scheduled checks, and Supabase Postgres for data and sign-in. That choice sets the
          beta limits, which are published on the <Link to="/pricing">pricing page</Link>.
        </p>
        <p>
          Security comes first: you can only monitor domains you have verified, every table is
          protected by row-level security, and secrets such as webhook URLs are encrypted.
        </p>
        <p>
          The source code is on <a href={REPO_URL}>GitHub</a>.
        </p>
      </Prose>
    </SiteLayout>
  );
}

export function DocsPage() {
  return (
    <SiteLayout>
      <PageHeader title="Documentation" intro="From sign-up to your first alert." />
      <Prose>
        <h2 id="domains">Verify a domain</h2>
        <p>
          Open <strong>Domains</strong>, add your domain and publish the DNS TXT record (or upload
          the file) shown. Monitors can only target verified domains and their subdomains.
        </p>
        <h2 id="monitors">Add a monitor</h2>
        <ul>
          <li>
            <strong>HTTP</strong>: a URL and the status codes you expect.
          </li>
          <li>
            <strong>Keyword</strong>: like HTTP, and the page must (or must not) contain a word.
          </li>
          <li>
            <strong>Heartbeat</strong>: your job calls a private URL; a late ping opens an incident.
          </li>
        </ul>
        <p>
          Checks run every 5 minutes in the beta. A monitor goes down after the number of failed
          checks you choose.
        </p>
        <h2 id="alerts">Alerts</h2>
        <p>
          In <strong>Notifications</strong>, add a Discord webhook or link a Telegram chat with the
          code shown. Alerts are sent when an incident opens, is acknowledged and is resolved.
        </p>
        <h2 id="agent">Server agent</h2>
        <p>
          In <strong>Servers</strong>, create an agent and copy its token. Install the binary from
          the GitHub releases and run it as a service; it uploads CPU, memory, disk and load every 5
          minutes and buffers when offline. Full steps are in{' '}
          <a href={`${REPO_URL}/blob/main/docs/AGENT.md`}>docs/AGENT.md</a>.
        </p>
        <h2 id="status-pages">Status pages</h2>
        <p>
          In <strong>Status pages</strong>, pick a slug, choose monitors and give each a public
          name, then publish. The page is at <code>/status/your-slug</code>.
        </p>
        <h2 id="maintenance">Maintenance windows</h2>
        <p>
          Schedule up to 7 days of maintenance. Selected monitors do not open incidents or send
          alerts during the window.
        </p>
        <h2 id="reports">Reports</h2>
        <p>
          <strong>Reports</strong> shows monthly uptime per monitor (UTC months) and exports CSV.
        </p>
        <h2 id="api">API</h2>
        <p>
          Create a key in <strong>Usage and API</strong> and send it as{' '}
          <code>Authorization: ApiKey cpk_…</code>. The OpenAPI description is served at{' '}
          <code>/v1/openapi.json</code> on the API; the reference is in{' '}
          <a href={`${REPO_URL}/blob/main/docs/API.md`}>docs/API.md</a>.
        </p>
        <h2 id="assistant">Local AI assistant (optional)</h2>
        <p>
          Turn it on in <strong>Account</strong> if you run Ollama on your computer. See{' '}
          <a href={`${REPO_URL}/blob/main/docs/AI_ASSISTANT.md`}>docs/AI_ASSISTANT.md</a>.
        </p>
      </Prose>
    </SiteLayout>
  );
}

export const FAQ: [string, string][] = [
  [
    'Is it really free?',
    'Yes, during the beta. There is no payment method to add and no trial that converts to a paid plan.',
  ],
  [
    'Why only 5-minute checks?',
    'The beta runs on free Cloudflare and Supabase plans. Five minutes keeps 20 accounts well inside those limits.',
  ],
  [
    'Why must I verify my domain?',
    'So CloudPulse cannot be used to send traffic to sites the user does not own.',
  ],
  [
    'Where do checks run from?',
    'From Cloudflare’s network, wherever the scheduled Worker runs. The location is recorded with each result.',
  ],
  [
    'How long is data kept?',
    'Raw results 7 days, hourly summaries 30 days, daily summaries and reports 400 days.',
  ],
  [
    'Can I monitor private servers?',
    'Install the server agent. It sends metrics out to CloudPulse, so no inbound port is needed.',
  ],
  [
    'Is there an uptime guarantee?',
    'No. The beta has no SLA, and free infrastructure can have its own outages.',
  ],
  [
    'Does the AI assistant send my data anywhere?',
    'No. It is off by default and talks only to Ollama on your own computer, after removing URLs, hosts, IPs, emails and tokens.',
  ],
];

export function FaqPage() {
  return (
    <SiteLayout>
      <PageHeader title="Frequently asked questions" />
      <div className="mx-auto max-w-3xl space-y-3 px-4 pb-16">
        {FAQ.map(([q, a]) => (
          <details key={q} className="rounded-lg border border-border bg-surface p-4">
            <summary className="cursor-pointer font-medium">{q}</summary>
            <p className="mt-2 text-muted">{a}</p>
          </details>
        ))}
      </div>
    </SiteLayout>
  );
}

export function ContactPage() {
  return (
    <SiteLayout>
      <PageHeader title="Contact" />
      <Prose>
        <p>CloudPulse is run by a small team. The fastest way to reach us:</p>
        <ul>
          <li>
            Bugs and feature requests: <a href={`${REPO_URL}/issues`}>open an issue on GitHub</a>.
          </li>
          <li>
            Security problems: please do not open a public issue. Use{' '}
            <a href={`${REPO_URL}/security/advisories/new`}>a private security advisory</a>.
          </li>
          <li>
            Beta access: <Link to="/sign-up">sign up</Link> while there is room.
          </li>
        </ul>
      </Prose>
    </SiteLayout>
  );
}

function DraftNotice() {
  return (
    <p
      role="note"
      className="rounded-md border border-degraded/40 bg-degraded/10 px-4 py-3 text-sm"
    >
      <strong>Draft.</strong> This text has not been reviewed by a lawyer and is not yet in force.
    </p>
  );
}

export function TermsPage() {
  return (
    <SiteLayout>
      <PageHeader title="Terms of service" intro="Draft for the CloudPulse beta" />
      <Prose>
        <DraftNotice />
        <h2>The beta</h2>
        <p>
          The service is provided free, as is, without any warranty or uptime commitment. Features
          and limits may change, and the beta may end with notice.
        </p>
        <h2>Acceptable use</h2>
        <ul>
          <li>Only monitor domains and servers you own or are allowed to monitor.</li>
          <li>Do not use CloudPulse to test load, attack, or scan other systems.</li>
          <li>Do not try to access other organizations’ data or get around limits.</li>
        </ul>
        <h2>Your data</h2>
        <p>
          You own your data. You can delete monitors, servers and organizations at any time; deleted
          data is removed from the database. There are no automatic backups during the beta.
        </p>
        <h2>Ending access</h2>
        <p>
          Accounts that break these terms may be suspended. You can stop using the service at any
          time.
        </p>
        <h2>Liability</h2>
        <p>
          To the extent the law allows, the operator is not liable for losses caused by missed or
          late alerts or by service outages.
        </p>
      </Prose>
    </SiteLayout>
  );
}

export function PrivacyPage() {
  return (
    <SiteLayout>
      <PageHeader title="Privacy policy" intro="Draft for the CloudPulse beta" />
      <Prose>
        <DraftNotice />
        <h2>What is collected</h2>
        <ul>
          <li>Account: email address, optional display name and time zone.</li>
          <li>
            Monitoring: the URLs, domains and settings you enter, check results, incidents and
            server metrics.
          </li>
          <li>Security: an audit log of changes in your organization, kept 90 days.</li>
        </ul>
        <h2>What is not collected</h2>
        <p>
          No advertising trackers or third-party analytics. Request headers, tokens and webhook URLs
          are not logged.
        </p>
        <h2>Where it is stored</h2>
        <p>
          Data is stored in Supabase (Postgres and Auth) and processed by Cloudflare Workers. Alerts
          are delivered through Discord or Telegram when you configure them.
        </p>
        <h2>Retention</h2>
        <p>
          Raw check results 7 days, hourly summaries 30 days, daily summaries 400 days, server
          metrics 7 days raw and 30 days hourly, delivery logs 30 days.
        </p>
        <h2>Your choices</h2>
        <p>
          You can export reports as CSV and delete your data from the app. For other requests, use
          the <Link to="/contact">contact page</Link>.
        </p>
      </Prose>
    </SiteLayout>
  );
}

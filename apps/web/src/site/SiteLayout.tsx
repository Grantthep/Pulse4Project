import { Menu, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { Brand } from '../components/Brand';
import { cn } from '../lib/cn';
import { metaFor, REPO_URL } from './meta';

const NAV = [
  { to: '/features', label: 'Features' },
  { to: '/demo', label: 'Demo' },
  { to: '/pricing', label: 'Pricing' },
  { to: '/docs', label: 'Docs' },
  { to: '/faq', label: 'FAQ' },
];

/** Keeps the document title and description in sync on client-side navigation. */
function useMeta() {
  const { pathname } = useLocation();
  useEffect(() => {
    const m = metaFor(pathname);
    document.title = m.title;
    document.querySelector('meta[name="description"]')?.setAttribute('content', m.description);
  }, [pathname]);
}

export function SiteLayout({ children }: { children: ReactNode }) {
  useMeta();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-h-screen flex-col bg-bg text-fg">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:rounded focus:bg-surface focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
          <Link to="/" aria-label="CloudPulse home">
            <Brand />
          </Link>
          <nav aria-label="Site" className="hidden items-center gap-6 text-sm md:flex">
            {NAV.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                className={({ isActive }) =>
                  cn('hover:text-fg', isActive ? 'font-medium text-fg' : 'text-muted')
                }
              >
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="hidden items-center gap-3 text-sm md:flex">
            <Link to="/app" className="text-muted hover:text-fg">
              Log in
            </Link>
            <Link
              to="/sign-up"
              className="rounded-md bg-accent px-3 py-1.5 font-medium text-accent-fg hover:opacity-90"
            >
              Join the free beta
            </Link>
          </div>
          <button
            type="button"
            className="rounded p-2 md:hidden"
            aria-label={open ? 'Close menu' : 'Open menu'}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? (
              <X className="h-5 w-5" aria-hidden />
            ) : (
              <Menu className="h-5 w-5" aria-hidden />
            )}
          </button>
        </div>
        {open && (
          <nav aria-label="Site (mobile)" className="border-t border-border px-4 py-3 md:hidden">
            <ul className="space-y-2 text-sm">
              {[
                ...NAV,
                { to: '/app', label: 'Log in' },
                { to: '/sign-up', label: 'Join the free beta' },
              ].map((n) => (
                <li key={n.to}>
                  <Link to={n.to} onClick={() => setOpen(false)}>
                    {n.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </header>
      <main id="main" className="flex-1">
        {children}
      </main>
      <footer className="border-t border-border text-sm text-muted">
        <div className="mx-auto grid max-w-6xl gap-6 px-4 py-8 sm:grid-cols-3">
          <div>
            <Brand />
            <p className="mt-2">Uptime and server monitoring that runs on free infrastructure.</p>
          </div>
          <nav aria-label="Footer">
            <ul className="space-y-1">
              <li>
                <Link to="/about">About</Link>
              </li>
              <li>
                <Link to="/contact">Contact</Link>
              </li>
              <li>
                <a href={REPO_URL} rel="noopener">
                  Source on GitHub
                </a>
              </li>
            </ul>
          </nav>
          <ul className="space-y-1">
            <li>
              <Link to="/legal/terms">Terms (draft)</Link>
            </li>
            <li>
              <Link to="/legal/privacy">Privacy (draft)</Link>
            </li>
          </ul>
        </div>
      </footer>
    </div>
  );
}

export function PageHeader({ title, intro }: { title: string; intro?: ReactNode }) {
  return (
    <div className="mx-auto max-w-3xl px-4 pb-6 pt-12 text-center">
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
      {intro && <p className="mt-3 text-lg text-muted">{intro}</p>}
    </div>
  );
}

export function Prose({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto max-w-3xl space-y-4 px-4 pb-16 leading-7 [&_a]:text-accent [&_a]:underline [&_code]:rounded [&_code]:bg-surface-2 [&_code]:px-1 [&_code]:text-sm [&_h2]:mt-8 [&_h2]:text-xl [&_h2]:font-semibold [&_li]:ml-5 [&_ol]:list-decimal [&_ul]:list-disc">
      {children}
    </div>
  );
}

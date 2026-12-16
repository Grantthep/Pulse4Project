import type { OrgSummary } from '@cloudpulse/shared';
import { useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  BellRing,
  Building2,
  ChevronsUpDown,
  Globe,
  LayoutDashboard,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  ScrollText,
  Settings,
  Siren,
  User,
  Users,
  Server,
  Wrench,
  Globe2,
  FileBarChart,
  Gauge,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate, useParams } from 'react-router';
import { cn } from '../lib/cn';
import { useMe } from '../lib/queries';
import { supabase } from '../lib/supabase';
import { Brand } from './Brand';
import { ThemeToggle } from './ThemeToggle';
import { RoleBadge } from './ui/badge';

const LAST_ORG = 'cp-last-org';
export const rememberOrg = (id: string) => localStorage.setItem(LAST_ORG, id);
export const lastOrg = () => localStorage.getItem(LAST_ORG);

function OrgSwitcher({ orgs, current }: { orgs: OrgSummary[]; current?: OrgSummary }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex h-9 max-w-64 items-center gap-2 rounded-md border border-border bg-surface px-3 text-sm hover:bg-surface-2"
      >
        <Building2 className="h-4 w-4 text-muted" aria-hidden />
        <span className="truncate font-medium">{current?.name ?? 'Select organization'}</span>
        <ChevronsUpDown className="h-4 w-4 text-muted" aria-hidden />
      </button>
      {open && (
        <div
          role="listbox"
          aria-label="Organizations"
          className="absolute left-0 z-40 mt-1 w-72 rounded-md border border-border bg-surface p-1 shadow-lg"
        >
          {orgs.map((o) => (
            <button
              key={o.id}
              role="option"
              aria-selected={o.id === current?.id}
              type="button"
              onClick={() => {
                setOpen(false);
                rememberOrg(o.id);
                navigate(`/app/orgs/${o.id}`);
              }}
              className={cn(
                'flex w-full items-center justify-between gap-2 rounded px-2 py-2 text-left text-sm hover:bg-surface-2',
                o.id === current?.id && 'bg-surface-2',
              )}
            >
              <span className="truncate">{o.name}</span>
              <RoleBadge role={o.role} />
            </button>
          ))}
          <div className="my-1 border-t border-border" />
          <Link
            to="/app/new"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2 rounded px-2 py-2 text-sm text-fg hover:bg-surface-2"
          >
            <Plus className="h-4 w-4" aria-hidden /> New organization
          </Link>
        </div>
      )}
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { orgId } = useParams();
  const me = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem('cp-sidebar') === 'collapsed',
  );
  const [mobileOpen, setMobileOpen] = useState(false);
  const orgs = me.data?.organizations ?? [];
  const current = orgs.find((o) => o.id === orgId);

  useEffect(() => {
    if (orgId) rememberOrg(orgId);
  }, [orgId]);

  const toggle = () => {
    localStorage.setItem('cp-sidebar', collapsed ? 'expanded' : 'collapsed');
    setCollapsed(!collapsed);
  };

  const signOut = async () => {
    await supabase.auth.signOut();
    qc.clear();
    navigate('/sign-in');
  };

  const nav = orgId
    ? [
        { to: `/app/orgs/${orgId}`, label: 'Overview', icon: LayoutDashboard, end: true },
        { to: `/app/orgs/${orgId}/monitors`, label: 'Monitors', icon: Activity },
        { to: `/app/orgs/${orgId}/servers`, label: 'Servers', icon: Server },
        { to: `/app/orgs/${orgId}/incidents`, label: 'Incidents', icon: Siren },
        { to: `/app/orgs/${orgId}/reports`, label: 'Reports', icon: FileBarChart },
        { to: `/app/orgs/${orgId}/maintenance`, label: 'Maintenance', icon: Wrench },
        { to: `/app/orgs/${orgId}/status-pages`, label: 'Status pages', icon: Globe2 },
        { to: `/app/orgs/${orgId}/domains`, label: 'Domains', icon: Globe },
        { to: `/app/orgs/${orgId}/notifications`, label: 'Notifications', icon: BellRing },
        { to: `/app/orgs/${orgId}/members`, label: 'Members', icon: Users },
        { to: `/app/orgs/${orgId}/usage`, label: 'Usage and API', icon: Gauge },
        { to: `/app/orgs/${orgId}/audit`, label: 'Audit log', icon: ScrollText },
        { to: `/app/orgs/${orgId}/settings`, label: 'Settings', icon: Settings },
      ]
    : [];

  const sidebar = (
    <nav aria-label="Main" className="flex h-full flex-col gap-1 p-3">
      <div
        className={cn(
          'mb-4 flex items-center px-1',
          collapsed ? 'justify-center' : 'justify-between',
        )}
      >
        <Link to="/app" aria-label="CloudPulse home">
          <Brand collapsed={collapsed} />
        </Link>
      </div>
      {nav.map(({ to, label, icon: Icon, end }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          title={collapsed ? label : undefined}
          onClick={() => setMobileOpen(false)}
          className={({ isActive }) =>
            cn(
              'flex h-9 items-center gap-3 rounded-md px-2.5 text-sm text-muted hover:bg-surface-2 hover:text-fg',
              isActive && 'bg-surface-2 font-medium text-fg',
              collapsed && 'justify-center px-0',
            )
          }
        >
          <Icon className="h-4 w-4 shrink-0" aria-hidden />
          {!collapsed && label}
        </NavLink>
      ))}
      <div className="mt-auto flex flex-col gap-1">
        <NavLink
          to="/app/account"
          title={collapsed ? 'Account' : undefined}
          className={({ isActive }) =>
            cn(
              'flex h-9 items-center gap-3 rounded-md px-2.5 text-sm text-muted hover:bg-surface-2 hover:text-fg',
              isActive && 'bg-surface-2 text-fg',
              collapsed && 'justify-center px-0',
            )
          }
        >
          <User className="h-4 w-4 shrink-0" aria-hidden />
          {!collapsed && 'Account'}
        </NavLink>
        <button
          type="button"
          onClick={toggle}
          className={cn(
            'hidden h-9 items-center gap-3 rounded-md px-2.5 text-sm text-muted hover:bg-surface-2 hover:text-fg md:flex',
            collapsed && 'justify-center px-0',
          )}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? (
            <PanelLeftOpen className="h-4 w-4" aria-hidden />
          ) : (
            <PanelLeftClose className="h-4 w-4" aria-hidden />
          )}
          {!collapsed && 'Collapse'}
        </button>
      </div>
    </nav>
  );

  return (
    <div className="flex h-full">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <aside
        className={cn(
          'hidden shrink-0 border-r border-border bg-surface transition-[width] md:block',
          collapsed ? 'w-16' : 'w-60',
        )}
      >
        {sidebar}
      </aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <button
            type="button"
            aria-label="Close menu"
            className="absolute inset-0 bg-black/40"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="absolute inset-y-0 left-0 w-64 border-r border-border bg-surface">
            {sidebar}
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center gap-3 border-b border-border bg-surface px-4">
          <button
            type="button"
            className="md:hidden"
            aria-label="Open menu"
            onClick={() => setMobileOpen(true)}
          >
            <Menu className="h-5 w-5" />
          </button>
          {orgs.length > 0 && <OrgSwitcher orgs={orgs} current={current} />}
          <div className="ml-auto flex items-center gap-3">
            <ThemeToggle />
            <span className="hidden text-sm text-muted sm:inline">{me.data?.email}</span>
            <button
              type="button"
              onClick={signOut}
              className="inline-flex h-9 items-center gap-2 rounded-md px-2 text-sm text-muted hover:bg-surface-2 hover:text-fg"
            >
              <LogOut className="h-4 w-4" aria-hidden />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </header>
        <main id="main" className="flex-1 overflow-y-auto p-4 md:p-8">
          <div className="mx-auto max-w-5xl">{children}</div>
        </main>
      </div>
    </div>
  );
}

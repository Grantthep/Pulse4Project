import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { PAGES } from '../site/meta';
import { siteRoutes } from '../site/routes';
import { DEMO_STATUS } from '../site/pages';

describe('marketing site', () => {
  it('has metadata for every route and every route has metadata', () => {
    expect(siteRoutes.map((r) => r.path).sort()).toEqual(PAGES.map((p) => p.path).sort());
    for (const p of PAGES) {
      expect(p.title).toMatch(/CloudPulse/);
      expect(p.description.length).toBeGreaterThan(40);
      expect(p.description.length).toBeLessThanOrEqual(160);
    }
  });

  it('keeps theme-init.js SITE_PATHS in sync with the pages', () => {
    const js = readFileSync(join(__dirname, '../../public/theme-init.js'), 'utf8');
    const block = js.match(/SITE_PATHS = \[([^\]]*)\]/)![1]!;
    const list = [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    expect(list.sort()).toEqual(PAGES.map((p) => p.path).sort());
  });

  it('labels the demo as demo data', () => {
    const router = createMemoryRouter(siteRoutes, { initialEntries: ['/demo'] });
    render(<RouterProvider router={router} />);
    expect(screen.getByRole('note')).toHaveTextContent(/Demo data/);
    expect(DEMO_STATUS.title).toMatch(/demo/i);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('marks legal pages as drafts and keeps them out of search', () => {
    for (const path of ['/legal/terms', '/legal/privacy']) {
      expect(PAGES.find((p) => p.path === path)?.noindex).toBe(true);
      const router = createMemoryRouter(siteRoutes, { initialEntries: [path] });
      const { unmount } = render(<RouterProvider router={router} />);
      expect(screen.getByRole('note')).toHaveTextContent(/not been reviewed by a lawyer/);
      unmount();
    }
  });
});

/** Build-time only: renders a marketing page to HTML for scripts/prerender.mjs. */
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { siteRoutes } from './routes';

export { PAGES, SITE_NAME } from './meta';

export function render(path: string): string {
  const router = createMemoryRouter(siteRoutes, { initialEntries: [path] });
  return renderToString(<RouterProvider router={router} />);
}

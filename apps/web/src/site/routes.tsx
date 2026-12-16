import {
  AboutPage,
  ContactPage,
  DemoPage,
  DocsPage,
  FaqPage,
  FeaturesPage,
  LandingPage,
  PricingPage,
  PrivacyPage,
  TermsPage,
} from './pages';

/** Public marketing pages. Kept free of the API client and auth so they can be prerendered. */
export const siteRoutes = [
  { path: '/', element: <LandingPage /> },
  { path: '/features', element: <FeaturesPage /> },
  { path: '/demo', element: <DemoPage /> },
  { path: '/pricing', element: <PricingPage /> },
  { path: '/about', element: <AboutPage /> },
  { path: '/docs', element: <DocsPage /> },
  { path: '/faq', element: <FaqPage /> },
  { path: '/contact', element: <ContactPage /> },
  { path: '/legal/terms', element: <TermsPage /> },
  { path: '/legal/privacy', element: <PrivacyPage /> },
];

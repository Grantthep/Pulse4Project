/**
 * Explains why an email link did not sign the visitor in. Supabase sends people back with an
 * `error_code`, or with a one-time `code` that only works in the browser that asked for the email
 * (PKCE). Without this, both cases end on a bare sign-in page.
 */
export type LinkProblem = 'expired' | 'other-browser' | 'reset-other-browser' | 'failed';

export function readLinkProblem(url: {
  pathname: string;
  search: string;
  hash: string;
}): LinkProblem | null {
  const query = new URLSearchParams(url.search);
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
  const get = (key: string) => query.get(key) ?? hash.get(key);
  if (get('error_code') === 'otp_expired') return 'expired';
  if (get('error_code') || get('error')) return 'failed';
  if (query.get('code'))
    return url.pathname === '/reset-password' ? 'reset-other-browser' : 'other-browser';
  return null;
}

// Read when the page loads, before supabase-js removes the parameters from the address.
let current = typeof window === 'undefined' ? null : readLinkProblem(window.location);

export const linkProblem = () => current;

/** Called once a session exists: the link worked, so there is nothing to explain. */
export const clearLinkProblem = () => {
  current = null;
};

export const LINK_PROBLEM_TEXT: Record<LinkProblem, string> = {
  expired:
    'That email link has expired or was already used. If your email is confirmed, sign in below. Otherwise use “Forgot password?” to get a new link, which also confirms your email.',
  'other-browser':
    'Links only sign you in on the browser where you signed up. Sign in below with your email and password.',
  'reset-other-browser':
    'Open the reset link in the same browser where you asked for it, or use “Forgot password?” here to get a new one.',
  failed: 'Sign-in did not finish. Try again.',
};

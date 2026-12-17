import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readLinkProblem } from '../lib/auth-link';

vi.mock('../lib/supabase', () => ({ supabase: { auth: {} } }));

const at = (url: string) => readLinkProblem(new URL(url, 'https://app.example'));

describe('readLinkProblem', () => {
  it('recognises expired links in the hash and the query', () => {
    expect(at('/app#error=access_denied&error_code=otp_expired&sb=')).toBe('expired');
    expect(at('/app?error=access_denied&error_code=otp_expired')).toBe('expired');
  });
  it('recognises other errors and one-time codes', () => {
    expect(at('/app?error=server_error')).toBe('failed');
    expect(at('/app?code=abc')).toBe('other-browser');
    expect(at('/reset-password?code=abc')).toBe('reset-other-browser');
  });
  it('is silent on ordinary pages', () => {
    expect(at('/sign-in?next=%2Fapp')).toBeNull();
  });
});

describe('Sign-in page after an expired link', () => {
  afterEach(() => window.history.replaceState(null, '', '/'));
  it('explains what happened', async () => {
    window.history.replaceState(null, '', '/app#error=access_denied&error_code=otp_expired');
    vi.resetModules();
    const { SignInPage } = await import('../pages/auth');
    const router = createMemoryRouter([{ path: '/', element: <SignInPage /> }]);
    render(<RouterProvider router={router} />);
    expect(screen.getByRole('status')).toHaveTextContent(/expired or was already used/);
  });
});

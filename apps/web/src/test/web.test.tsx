import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { safeNext } from '../components/RequireAuth';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { slugify } from '../pages/app/home';

const signInWithPassword = vi.fn();
vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: {
      signInWithPassword: (...args: unknown[]) => signInWithPassword(...args),
      getSession: async () => ({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  },
}));

describe('safeNext', () => {
  it('allows same-site paths and rejects open redirects', () => {
    expect(safeNext('/app/orgs/1')).toBe('/app/orgs/1');
    expect(safeNext('//evil.example')).toBe('/app');
    expect(safeNext('https://evil.example')).toBe('/app');
    expect(safeNext('/\\evil.example')).toBe('/app');
    expect(safeNext(null)).toBe('/app');
  });
});

describe('slugify', () => {
  it('derives a valid slug from a name', () => {
    expect(slugify('Acme Co.')).toBe('acme-co');
    expect(slugify('  Ünïcode — Team  ')).toBe('unicode-team');
    expect(slugify('x'.repeat(60))).toHaveLength(40);
  });
});

describe('Field', () => {
  it('links the label, control and error for assistive tech', () => {
    render(
      <Field label="Email" error="Enter a valid email address">
        <Input />
      </Field>,
    );
    const input = screen.getByLabelText('Email');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Enter a valid email address');
  });
});

describe('Sign-in page', () => {
  async function renderSignIn() {
    const { SignInPage } = await import('../pages/auth');
    const router = createMemoryRouter(
      [
        { path: '/sign-in', element: <SignInPage /> },
        { path: '/app', element: <p>App home</p> },
      ],
      { initialEntries: ['/sign-in'] },
    );
    render(<RouterProvider router={router} />);
  }

  it('validates before calling Supabase', async () => {
    await renderSignIn();
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument();
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it('shows a plain message for wrong credentials', async () => {
    signInWithPassword.mockResolvedValueOnce({ error: { message: 'Invalid login credentials' } });
    await renderSignIn();
    await userEvent.type(screen.getByLabelText('Email'), 'a@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'whatever');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect.');
  });

  it('navigates to the app after signing in', async () => {
    signInWithPassword.mockResolvedValueOnce({ error: null });
    await renderSignIn();
    await userEvent.type(screen.getByLabelText('Email'), 'a@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'Correct-Horse-1');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('App home')).toBeInTheDocument();
  });
});

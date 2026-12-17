import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { z } from 'zod';
import { AuthLayout } from '../components/AuthLayout';
import { safeNext } from '../components/RequireAuth';
import { Button } from '../components/ui/button';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { LINK_PROBLEM_TEXT, linkProblem } from '../lib/auth-link';
import { supabase } from '../lib/supabase';

const email = z.string().trim().email('Enter a valid email address');
// Length, not composition rules (ASVS 5.0 V6.2; security review F-3). A passphrase is fine.
const password = z
  .string()
  .min(12, 'Use at least 12 characters')
  .max(128, 'Use at most 128 characters');

// The production Supabase project also asks for these characters and rejects passwords without them.
const PASSWORD_HINT =
  'At least 12 characters, with a lowercase letter, a capital letter, a number and a symbol.';

/** Maps Supabase Auth errors to plain messages. */
function authMessage(message: string): string {
  if (/BETA_FULL|Database error saving new user/i.test(message))
    return 'The beta is full right now. Ask for an invitation.';
  if (/Invalid login credentials/i.test(message)) return 'Email or password is incorrect.';
  if (/Email not confirmed/i.test(message))
    return 'Confirm your email first. Check your inbox and spam folder for the link.';
  if (/Password should (be at least|contain)/i.test(message))
    return `Use a stronger password. ${PASSWORD_HINT}`;
  if (/rate limit/i.test(message))
    return 'Too many emails were sent recently. Try again in an hour.';
  return message;
}

function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p
      role="alert"
      className="rounded-md border border-down/40 bg-down/10 px-3 py-2 text-sm text-down"
    >
      {message}
    </p>
  );
}

function GitHubMark() {
  return (
    <svg viewBox="0 0 16 16" className="h-4 w-4" aria-hidden fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

function GitHubButton({ next }: { next: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="secondary"
      className="w-full"
      loading={busy}
      onClick={async () => {
        setBusy(true);
        await supabase.auth.signInWithOAuth({
          provider: 'github',
          options: { redirectTo: `${window.location.origin}${next}` },
        });
      }}
    >
      <GitHubMark /> Continue with GitHub
    </Button>
  );
}

export function SignInPage() {
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [problem] = useState(linkProblem);
  const form = useForm({
    resolver: zodResolver(z.object({ email, password: z.string().min(1, 'Enter your password') })),
  });

  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    const { error: err } = await supabase.auth.signInWithPassword(values);
    if (err) return setError(authMessage(err.message));
    navigate(next, { replace: true });
  });

  return (
    <AuthLayout
      title="Sign in"
      subtitle="Welcome back to CloudPulse."
      footer={
        <>
          No account?{' '}
          <Link className="text-accent underline" to={`/sign-up?next=${encodeURIComponent(next)}`}>
            Create one
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {problem && !error && (
          <p role="status" className="rounded-md border border-border px-3 py-2 text-sm text-fg">
            {LINK_PROBLEM_TEXT[problem]}
          </p>
        )}
        <FormError message={error} />
        <Field label="Email" error={form.formState.errors.email?.message}>
          <Input type="email" autoComplete="email" {...form.register('email')} />
        </Field>
        <Field label="Password" error={form.formState.errors.password?.message}>
          <Input type="password" autoComplete="current-password" {...form.register('password')} />
        </Field>
        <div className="flex justify-end">
          <Link to="/forgot-password" className="text-sm text-accent hover:underline">
            Forgot password?
          </Link>
        </div>
        <Button type="submit" className="w-full" loading={form.formState.isSubmitting}>
          Sign in
        </Button>
        <GitHubButton next={next} />
      </form>
    </AuthLayout>
  );
}

export function SignUpPage() {
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const form = useForm({
    resolver: zodResolver(
      z.object({
        display_name: z.string().trim().min(1, 'Enter your name').max(80),
        email,
        password,
      }),
    ),
  });

  const onSubmit = form.handleSubmit(async ({ display_name, email: addr, password: pw }) => {
    setError(null);
    const { error: err } = await supabase.auth.signUp({
      email: addr,
      password: pw,
      options: { data: { display_name }, emailRedirectTo: `${window.location.origin}${next}` },
    });
    if (err) return setError(authMessage(err.message));
    setSentTo(addr);
  });

  if (sentTo) {
    return (
      <AuthLayout title="Check your email" subtitle={`We sent a confirmation link to ${sentTo}.`}>
        <p className="text-sm text-muted">
          It can take a few minutes. Check your spam folder too. Open the link in this same browser;
          on another device, you will need to sign in afterwards.
        </p>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Create your account"
      subtitle="CloudPulse is in an invite-only beta with 20 places."
      footer={
        <>
          Already have an account?{' '}
          <Link className="text-accent underline" to={`/sign-in?next=${encodeURIComponent(next)}`}>
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <FormError message={error} />
        <Field label="Name" error={form.formState.errors.display_name?.message}>
          <Input autoComplete="name" {...form.register('display_name')} />
        </Field>
        <Field label="Email" error={form.formState.errors.email?.message}>
          <Input type="email" autoComplete="email" {...form.register('email')} />
        </Field>
        <Field
          label="Password"
          error={form.formState.errors.password?.message}
          hint={PASSWORD_HINT}
        >
          <Input type="password" autoComplete="new-password" {...form.register('password')} />
        </Field>
        <Button type="submit" className="w-full" loading={form.formState.isSubmitting}>
          Create account
        </Button>
        <GitHubButton next={next} />
      </form>
    </AuthLayout>
  );
}

export function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useForm({ resolver: zodResolver(z.object({ email })) });
  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    const { error: err } = await supabase.auth.resetPasswordForEmail(values.email, {
      redirectTo: `${window.location.origin}/reset-password`,
    });
    if (err) return setError(authMessage(err.message));
    setSent(true);
  });
  return (
    <AuthLayout
      title="Reset your password"
      footer={
        <Link className="text-accent underline" to="/sign-in">
          Back to sign in
        </Link>
      }
    >
      {sent ? (
        <p className="text-sm text-muted" role="status">
          If an account exists for that address, a reset link is on its way. Check your spam folder
          too, and open the link in this same browser.
        </p>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <FormError message={error} />
          <Field label="Email" error={form.formState.errors.email?.message}>
            <Input type="email" autoComplete="email" {...form.register('email')} />
          </Field>
          <Button type="submit" className="w-full" loading={form.formState.isSubmitting}>
            Send reset link
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}

export function ResetPasswordPage() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const form = useForm({ resolver: zodResolver(z.object({ password })) });
  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    const { error: err } = await supabase.auth.updateUser({ password: values.password });
    if (err) return setError(authMessage(err.message));
    navigate('/app', { replace: true });
  });
  return (
    <AuthLayout
      title="Choose a new password"
      subtitle="Open this page from the link in your reset email."
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <FormError message={error} />
        <Field
          label="New password"
          error={form.formState.errors.password?.message}
          hint={PASSWORD_HINT}
        >
          <Input type="password" autoComplete="new-password" {...form.register('password')} />
        </Field>
        <Button type="submit" className="w-full" loading={form.formState.isSubmitting}>
          Update password
        </Button>
      </form>
    </AuthLayout>
  );
}

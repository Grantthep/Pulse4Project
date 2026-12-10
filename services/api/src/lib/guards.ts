import { hasRole, type Role } from '@cloudpulse/shared';
import type { Context } from 'hono';
import type { AppEnv } from '../app';
import { AppError } from './problem';

/** Application-level role check. The database functions enforce the same rule again. */
export function requireRole(c: Context<AppEnv>, role: Role): void {
  if (!hasRole(c.get('orgRole'), role)) {
    throw new AppError('FORBIDDEN', `Requires the ${role} role.`);
  }
}

export function encodeCursor(value: string | number): string {
  return btoa(String(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeBigintCursor(cursor: string | undefined): string | null {
  if (!cursor) return null;
  try {
    const raw = atob(cursor.replace(/-/g, '+').replace(/_/g, '/'));
    if (!/^\d{1,19}$/.test(raw)) throw new Error('bad cursor');
    return raw;
  } catch {
    throw new AppError('VALIDATION', 'Invalid cursor.');
  }
}

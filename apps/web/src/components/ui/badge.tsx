import type { Role } from '@cloudpulse/shared';
import { cn } from '../../lib/cn';

const roleStyles: Record<Role, string> = {
  owner: 'bg-electric-500/15 text-electric-600 dark:text-electric-400',
  admin: 'bg-violet-500/15 text-violet-700 dark:text-violet-300',
  member: 'bg-surface-2 text-fg',
  viewer: 'bg-surface-2 text-muted',
};

export function RoleBadge({ role }: { role: Role }) {
  return (
    <span
      className={cn(
        'inline-flex rounded px-2 py-0.5 text-xs font-medium capitalize',
        roleStyles[role],
      )}
    >
      {role}
    </span>
  );
}

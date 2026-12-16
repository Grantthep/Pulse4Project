import { Activity } from 'lucide-react';

export function Brand({ collapsed = false }: { collapsed?: boolean }) {
  return (
    <span className="flex items-center gap-2 font-semibold tracking-tight text-fg">
      <span className="grid h-7 w-7 place-items-center rounded-md bg-navy-900 text-electric-400 dark:bg-navy-700">
        <Activity className="h-4 w-4" aria-hidden />
      </span>
      {!collapsed && <span>CloudPulse</span>}
    </span>
  );
}

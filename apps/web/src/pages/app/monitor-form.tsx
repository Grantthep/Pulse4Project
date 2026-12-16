import {
  createMonitorSchema,
  INTERVAL_CHOICES,
  updateMonitorSchema,
  type Monitor,
  type MonitorType,
} from '@cloudpulse/shared';
import { useState } from 'react';
import { Button } from '../../components/ui/button';
import { Field } from '../../components/ui/field';
import { Input, Select } from '../../components/ui/input';
import { intervalLabel } from '../../components/status';

export interface MonitorFormValues {
  type: MonitorType;
  name: string;
  url: string;
  method: 'GET' | 'HEAD';
  keyword: string;
  keyword_mode: 'present' | 'absent';
  interval_s: number;
  timeout_ms: number;
  expected_status_min: number;
  expected_status_max: number;
  failure_threshold: number;
  recovery_threshold: number;
  latency_threshold_ms: string;
}

export function initialValues(m?: Monitor): MonitorFormValues {
  return {
    type: m?.type ?? 'http',
    name: m?.name ?? '',
    url: m?.url ?? 'https://',
    method: m?.method ?? 'GET',
    keyword: m?.keyword ?? '',
    keyword_mode: m?.keyword_mode ?? 'present',
    interval_s: m?.interval_s ?? 300,
    timeout_ms: m?.timeout_ms ?? 10_000,
    expected_status_min: m?.expected_status_min ?? 200,
    expected_status_max: m?.expected_status_max ?? 399,
    failure_threshold: m?.failure_threshold ?? 2,
    recovery_threshold: m?.recovery_threshold ?? 2,
    latency_threshold_ms: m?.latency_threshold_ms ? String(m.latency_threshold_ms) : '',
  };
}

/** Converts form values to an API body for create (full) or update (every editable field). */
export function toBody(v: MonitorFormValues, mode: 'create' | 'edit') {
  const common = {
    name: v.name.trim(),
    interval_s: v.interval_s,
    failure_threshold: v.failure_threshold,
    recovery_threshold: v.recovery_threshold,
  };
  if (v.type === 'heartbeat') return mode === 'create' ? { type: v.type, ...common } : common;
  const http = {
    url: v.url.trim(),
    method: v.type === 'keyword' ? ('GET' as const) : v.method,
    timeout_ms: v.timeout_ms,
    expected_status_min: v.expected_status_min,
    expected_status_max: v.expected_status_max,
    latency_threshold_ms: v.latency_threshold_ms ? Number(v.latency_threshold_ms) : null,
    ...(v.type === 'keyword' ? { keyword: v.keyword, keyword_mode: v.keyword_mode } : {}),
  };
  return mode === 'create' ? { type: v.type, ...common, ...http } : { ...common, ...http };
}

export function validate(v: MonitorFormValues, mode: 'create' | 'edit'): Record<string, string> {
  const schema = mode === 'create' ? createMonitorSchema : updateMonitorSchema;
  const r = schema.safeParse(toBody(v, mode));
  if (r.success) return {};
  const errors: Record<string, string> = {};
  for (const issue of r.error.issues) {
    const key = String(issue.path[0] ?? 'form');
    errors[key] ??= issue.message;
  }
  return errors;
}

export function MonitorForm({
  mode,
  initial,
  submitting,
  serverErrors,
  onSubmit,
  onCancel,
}: {
  mode: 'create' | 'edit';
  initial: MonitorFormValues;
  submitting: boolean;
  serverErrors?: Record<string, string>;
  onSubmit: (body: ReturnType<typeof toBody>) => void;
  onCancel?: () => void;
}) {
  const [v, setV] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const all = { ...errors, ...serverErrors };
  const set = <K extends keyof MonitorFormValues>(k: K, value: MonitorFormValues[K]) =>
    setV((s) => ({ ...s, [k]: value }));
  const num =
    (k: keyof MonitorFormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      set(k, Number(e.target.value) as never);

  return (
    <form
      noValidate
      className="space-y-5 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        const errs = validate(v, mode);
        setErrors(errs);
        if (Object.keys(errs).length === 0) onSubmit(toBody(v, mode));
      }}
    >
      {mode === 'create' && (
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-fg">Type</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {(
              [
                ['http', 'HTTP(S)', 'Checks the status code and response time.'],
                ['keyword', 'Keyword', 'Also checks that the page contains (or lacks) some text.'],
                [
                  'heartbeat',
                  'Heartbeat',
                  'Your cron job or script pings us; we alert if it stops.',
                ],
              ] as const
            ).map(([value, label, hint]) => (
              <label
                key={value}
                className="flex cursor-pointer gap-2 rounded-md border border-border p-3 has-[:checked]:border-accent has-[:checked]:bg-accent/5"
              >
                <input
                  type="radio"
                  name="type"
                  value={value}
                  checked={v.type === value}
                  onChange={() => set('type', value)}
                  className="mt-1"
                />
                <span>
                  <span className="block text-sm font-medium text-fg">{label}</span>
                  <span className="block text-xs text-muted">{hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" error={all.name}>
          <Input
            value={v.name}
            onChange={(e) => set('name', e.target.value)}
            maxLength={80}
            placeholder="Homepage"
          />
        </Field>
        <Field label="Check every" hint="The beta minimum is 5 minutes.">
          <Select value={v.interval_s} onChange={num('interval_s')}>
            {INTERVAL_CHOICES.map((s) => (
              <option key={s} value={s}>
                {intervalLabel(s)}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      {v.type !== 'heartbeat' && (
        <>
          <Field
            label="URL"
            error={all.url}
            hint="Must be on a verified domain. Ports 80, 443, 8080 and 8443 only."
          >
            <Input
              value={v.url}
              onChange={(e) => set('url', e.target.value)}
              inputMode="url"
              autoComplete="off"
            />
          </Field>
          {v.type === 'keyword' && (
            <div className="grid gap-4 sm:grid-cols-[1fr_12rem]">
              <Field
                label="Keyword"
                error={all.keyword}
                hint="Case-sensitive. Only the first 64 KB of the page is read."
              >
                <Input
                  value={v.keyword}
                  onChange={(e) => set('keyword', e.target.value)}
                  maxLength={128}
                />
              </Field>
              <Field label="Alert when the keyword is">
                <Select
                  value={v.keyword_mode}
                  onChange={(e) => set('keyword_mode', e.target.value as 'present' | 'absent')}
                >
                  <option value="present">missing</option>
                  <option value="absent">present</option>
                </Select>
              </Field>
            </div>
          )}
          <details className="rounded-md border border-border">
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-fg">
              Advanced
            </summary>
            <div className="grid gap-4 p-3 sm:grid-cols-3">
              {v.type === 'http' && (
                <Field label="Method">
                  <Select
                    value={v.method}
                    onChange={(e) => set('method', e.target.value as 'GET' | 'HEAD')}
                  >
                    <option>GET</option>
                    <option>HEAD</option>
                  </Select>
                </Field>
              )}
              <Field label="Timeout (ms)" error={all.timeout_ms}>
                <Input
                  type="number"
                  min={1000}
                  max={10000}
                  step={500}
                  value={v.timeout_ms}
                  onChange={num('timeout_ms')}
                />
              </Field>
              <Field
                label="Slow above (ms)"
                hint="Marks the check degraded."
                error={all.latency_threshold_ms}
              >
                <Input
                  type="number"
                  min={100}
                  max={60000}
                  placeholder="off"
                  value={v.latency_threshold_ms}
                  onChange={(e) => set('latency_threshold_ms', e.target.value)}
                />
              </Field>
              <Field label="Lowest OK status" error={all.expected_status_min}>
                <Input
                  type="number"
                  min={100}
                  max={599}
                  value={v.expected_status_min}
                  onChange={num('expected_status_min')}
                />
              </Field>
              <Field label="Highest OK status" error={all.expected_status_max}>
                <Input
                  type="number"
                  min={100}
                  max={599}
                  value={v.expected_status_max}
                  onChange={num('expected_status_max')}
                />
              </Field>
            </div>
          </details>
        </>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Mark down after" hint="Consecutive failed checks.">
          <Select value={v.failure_threshold} onChange={num('failure_threshold')}>
            {[1, 2, 3, 5].map((n) => (
              <option key={n} value={n}>
                {n} {n === 1 ? 'failure' : 'failures'}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Mark up again after" hint="Consecutive successful checks.">
          <Select value={v.recovery_threshold} onChange={num('recovery_threshold')}>
            {[1, 2, 3].map((n) => (
              <option key={n} value={n}>
                {n} {n === 1 ? 'success' : 'successes'}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      {all.form && (
        <p className="text-sm text-down" role="alert">
          {all.form}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" loading={submitting}>
          {mode === 'create' ? 'Create monitor' : 'Save changes'}
        </Button>
        {onCancel && (
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

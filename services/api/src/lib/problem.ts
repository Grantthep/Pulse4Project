import type { ErrorCode, Problem } from '@cloudpulse/shared';

const STATUS: Record<ErrorCode, number> = {
  VALIDATION: 422,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  LIMIT_ORGS: 409,
  LAST_OWNER: 409,
  INVITE_INVALID: 400,
  SLUG_TAKEN: 409,
  DOMAIN_NOT_VERIFIED: 409,
  DOMAIN_TAKEN: 409,
  URL_POLICY: 422,
  LIMIT_MONITORS: 409,
  LIMIT_AGENTS: 409,
  LIMIT_STATUS_PAGES: 409,
  LIMIT_API_KEYS: 409,
  GLOBAL_CAPACITY: 503,
  INTERNAL: 500,
};

const TITLES: Record<ErrorCode, string> = {
  VALIDATION: 'Invalid request',
  UNAUTHENTICATED: 'Authentication required',
  FORBIDDEN: 'Not allowed',
  NOT_FOUND: 'Not found',
  CONFLICT: 'Conflict',
  RATE_LIMITED: 'Too many requests',
  LIMIT_ORGS: 'Organization limit reached',
  LAST_OWNER: 'Last owner',
  INVITE_INVALID: 'Invitation not valid',
  SLUG_TAKEN: 'Slug already taken',
  DOMAIN_NOT_VERIFIED: 'Domain not verified',
  DOMAIN_TAKEN: 'Domain already added',
  URL_POLICY: 'URL not allowed',
  LIMIT_MONITORS: 'Monitor limit reached',
  LIMIT_AGENTS: 'Agent limit reached',
  LIMIT_STATUS_PAGES: 'Status page limit reached',
  LIMIT_API_KEYS: 'API key limit reached',
  GLOBAL_CAPACITY: 'Beta capacity reached',
  INTERNAL: 'Something went wrong',
};

export class AppError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    readonly detail?: string,
    readonly errors?: { path: string; message: string }[],
  ) {
    super(detail ?? code);
    this.status = STATUS[code];
  }
}

export function toProblem(err: AppError, requestId: string, docsBase: string): Problem {
  return {
    type: `${docsBase}/errors/${err.code.toLowerCase().replace(/_/g, '-')}`,
    title: TITLES[err.code],
    status: err.status,
    code: err.code,
    ...(err.detail ? { detail: err.detail } : {}),
    ...(err.errors ? { errors: err.errors } : {}),
    request_id: requestId,
  };
}

interface PgLikeError {
  code?: string;
  message?: string;
  detail?: string;
  constraint_name?: string;
  constraint?: string;
}

const APP_CODES = new Set<string>(Object.keys(STATUS));

/** Maps Postgres errors (raised by app.* functions or constraints) to AppErrors. */
export function fromDbError(e: unknown): AppError | null {
  if (!e || typeof e !== 'object') return null;
  const pg = e as PgLikeError;
  if (pg.code === 'P0001' && pg.message && APP_CODES.has(pg.message)) {
    return new AppError(pg.message as ErrorCode, pg.detail);
  }
  if (pg.code === 'P0001' && pg.message === 'BETA_FULL') {
    return new AppError('CONFLICT', 'The beta is full.');
  }
  const constraint = pg.constraint_name ?? pg.constraint;
  if (pg.code === '23505' && constraint === 'organizations_slug_key') {
    return new AppError('SLUG_TAKEN', 'That slug is already in use.');
  }
  if (pg.code === '23505' && constraint === 'verified_domains_org_id_domain_key') {
    return new AppError('DOMAIN_TAKEN', 'This domain is already added to the organization.');
  }
  if (pg.code === '23505' && constraint === 'monitors_org_id_name_key') {
    return new AppError('CONFLICT', 'A monitor with this name already exists.');
  }
  if (pg.code === '23505' && constraint === 'status_pages_slug_key') {
    return new AppError('SLUG_TAKEN', 'That status page address is already in use.');
  }
  if (pg.code === '23505' && constraint === 'agents_org_id_name_key') {
    return new AppError('CONFLICT', 'An agent with this name already exists.');
  }
  if (pg.code === '23505') return new AppError('CONFLICT');
  if (pg.code === '23514' || pg.code === '22P02') return new AppError('VALIDATION');
  if (pg.code === '42501') return new AppError('FORBIDDEN');
  return null;
}

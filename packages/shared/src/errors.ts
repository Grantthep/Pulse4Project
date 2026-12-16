/** Stable error codes returned in RFC 9457 problem responses (`code` field). */
export const ERROR_CODES = {
  VALIDATION: 'VALIDATION',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  RATE_LIMITED: 'RATE_LIMITED',
  LIMIT_ORGS: 'LIMIT_ORGS',
  LAST_OWNER: 'LAST_OWNER',
  INVITE_INVALID: 'INVITE_INVALID',
  SLUG_TAKEN: 'SLUG_TAKEN',
  INTERNAL: 'INTERNAL',
} as const;
export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export interface Problem {
  type: string;
  title: string;
  status: number;
  code: ErrorCode;
  detail?: string;
  request_id?: string;
  errors?: { path: string; message: string }[];
}

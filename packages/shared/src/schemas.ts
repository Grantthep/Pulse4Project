import { z } from 'zod';
import { ROLES } from './roles';

export const roleSchema = z.enum(ROLES);

/** Lowercase letters, digits and single hyphens; 3–40 chars; not starting or ending with a hyphen. */
export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(40)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and single hyphens');

export const orgNameSchema = z.string().trim().min(2).max(80);

export const createOrgSchema = z.object({ name: orgNameSchema, slug: slugSchema });
export type CreateOrgInput = z.infer<typeof createOrgSchema>;

export const updateOrgSchema = z.object({ name: orgNameSchema });
export type UpdateOrgInput = z.infer<typeof updateOrgSchema>;

export const deleteOrgSchema = z.object({ confirm: z.string() });

export const updateMeSchema = z
  .object({
    display_name: z.string().trim().min(1).max(80).optional(),
    time_zone: z
      .string()
      .max(64)
      .refine((tz) => {
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: tz });
          return true;
        } catch {
          return false;
        }
      }, 'Unknown time zone')
      .optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateMeInput = z.infer<typeof updateMeSchema>;

export const createInvitationSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  role: roleSchema.exclude(['owner']),
});
export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;

export const acceptInvitationSchema = z.object({
  token: z.string().regex(/^cpi_[A-Za-z0-9_-]{43}$/, 'Invalid invitation token'),
});

export const updateMemberSchema = z.object({ role: roleSchema });

export const uuidSchema = z.string().uuid();

export const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(200).optional(),
});

/** Response shapes */
export interface OrgSummary {
  id: string;
  name: string;
  slug: string;
  role: z.infer<typeof roleSchema>;
  plan_id: string;
}

export interface Me {
  id: string;
  email: string | null;
  display_name: string | null;
  time_zone: string;
  organizations: OrgSummary[];
}

export interface Member {
  user_id: string;
  email: string | null;
  display_name: string | null;
  role: z.infer<typeof roleSchema>;
  joined_at: string;
}

export interface Invitation {
  id: string;
  email: string;
  role: z.infer<typeof roleSchema>;
  expires_at: string;
  created_at: string;
}

export interface AuditLogEntry {
  id: string;
  action: string;
  actor_user_id: string | null;
  target_type: string | null;
  target_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface Page<T> {
  data: T[];
  next_cursor: string | null;
}

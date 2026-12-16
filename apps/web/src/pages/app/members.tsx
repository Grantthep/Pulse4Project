import { createInvitationSchema, hasRole, ROLES, type Role } from '@cloudpulse/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, MailPlus, Users } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useParams } from 'react-router';
import { AppShell } from '../../components/AppShell';
import { RoleBadge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardHeader } from '../../components/ui/card';
import { EmptyState } from '../../components/ui/empty';
import { Field } from '../../components/ui/field';
import { Input, Select } from '../../components/ui/input';
import { LoadingRows } from '../../components/ui/skeleton';
import { useToast } from '../../components/ui/toast';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { keys, useInvitations, useMembers, useOrg } from '../../lib/queries';

interface CreatedInvite {
  email: string;
  accept_url: string;
  expires_at: string;
}

function InviteForm({
  orgId,
  onCreated,
}: {
  orgId: string;
  onCreated: (i: CreatedInvite) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const form = useForm({
    resolver: zodResolver(createInvitationSchema),
    defaultValues: { email: '', role: 'member' as const },
  });
  const invite = useMutation({
    mutationFn: (body: { email: string; role: string }) =>
      api<CreatedInvite>(`/v1/orgs/${orgId}/invitations`, { method: 'POST', body }),
    onSuccess: (inv) => {
      form.reset({ email: '', role: form.getValues('role') });
      void qc.invalidateQueries({ queryKey: keys.invitations(orgId) });
      onCreated(inv);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <form
      onSubmit={form.handleSubmit((v) => invite.mutate(v))}
      className="grid gap-3 p-5 sm:grid-cols-[1fr_10rem_auto] sm:items-end"
      noValidate
    >
      <Field label="Email" error={form.formState.errors.email?.message}>
        <Input type="email" placeholder="teammate@example.com" {...form.register('email')} />
      </Field>
      <Field label="Role">
        <Select {...form.register('role')}>
          <option value="viewer">Viewer</option>
          <option value="member">Member</option>
          <option value="admin">Admin</option>
        </Select>
      </Field>
      <Button type="submit" loading={invite.isPending}>
        <MailPlus className="h-4 w-4" aria-hidden /> Create invite link
      </Button>
    </form>
  );
}

function InviteLink({ invite }: { invite: CreatedInvite }) {
  const [copied, setCopied] = useState(false);
  return (
    <div
      className="mx-5 mb-5 rounded-md border border-electric-500/40 bg-electric-500/10 p-4"
      role="status"
    >
      <p className="text-sm font-medium">Invite link for {invite.email}</p>
      <p className="mt-1 text-sm text-muted">
        Send this link yourself. It is shown only once, works only for that email address, and
        expires {new Date(invite.expires_at).toLocaleDateString()}.
      </p>
      <div className="mt-3 flex gap-2">
        <Input
          readOnly
          value={invite.accept_url}
          aria-label="Invitation link"
          onFocus={(e) => e.currentTarget.select()}
          className="font-mono text-xs"
        />
        <Button
          variant="secondary"
          onClick={async () => {
            await navigator.clipboard.writeText(invite.accept_url);
            setCopied(true);
          }}
        >
          {copied ? (
            <Check className="h-4 w-4" aria-hidden />
          ) : (
            <Copy className="h-4 w-4" aria-hidden />
          )}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  );
}

export function MembersPage() {
  const { orgId = '' } = useParams();
  const { session } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const org = useOrg(orgId);
  const members = useMembers(orgId);
  const myRole: Role = org.data?.role ?? 'viewer';
  const isAdmin = hasRole(myRole, 'admin');
  const invitations = useInvitations(orgId, isAdmin);
  const [created, setCreated] = useState<CreatedInvite | null>(null);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: keys.members(orgId) });
    void qc.invalidateQueries({ queryKey: keys.org(orgId) });
  };
  const changeRole = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: Role }) =>
      api(`/v1/orgs/${orgId}/members/${userId}`, { method: 'PATCH', body: { role } }),
    onSuccess: () => {
      toast.success('Role updated.');
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (userId: string) =>
      api(`/v1/orgs/${orgId}/members/${userId}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Member removed.');
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/v1/orgs/${orgId}/invitations/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Invitation revoked.');
      void qc.invalidateQueries({ queryKey: keys.invitations(orgId) });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const assignable = ROLES.filter((r) => r !== 'owner' || myRole === 'owner');

  return (
    <AppShell>
      <h1 className="text-2xl font-semibold tracking-tight">Members</h1>
      <p className="mt-1 text-sm text-muted">People in this organization and what they can do.</p>

      <div className="mt-6 space-y-6">
        {isAdmin && (
          <Card>
            <CardHeader
              title="Invite someone"
              description="CloudPulse doesn't send invitation emails during the beta. You share the link."
            />
            <InviteForm orgId={orgId} onCreated={setCreated} />
            {created && <InviteLink invite={created} />}
          </Card>
        )}

        <Card>
          <CardHeader title="Members" />
          {members.isPending ? (
            <LoadingRows />
          ) : members.isError ? (
            <p className="p-5 text-sm text-down">{errorMessage(members.error)}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-muted">
                  <tr>
                    <th scope="col" className="px-5 py-2 font-medium">
                      Person
                    </th>
                    <th scope="col" className="px-5 py-2 font-medium">
                      Role
                    </th>
                    <th scope="col" className="px-5 py-2 font-medium">
                      Joined
                    </th>
                    <th scope="col" className="px-5 py-2">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {members.data.data.map((m) => {
                    const isMe = m.user_id === session?.user.id;
                    const canEdit = isAdmin && !isMe && (m.role !== 'owner' || myRole === 'owner');
                    return (
                      <tr key={m.user_id} className="border-t border-border">
                        <td className="px-5 py-3">
                          <div className="font-medium">
                            {m.display_name ?? m.email}
                            {isMe && <span className="ml-2 text-xs text-muted">(you)</span>}
                          </div>
                          {m.display_name && <div className="text-muted">{m.email}</div>}
                        </td>
                        <td className="px-5 py-3">
                          {canEdit ? (
                            <Select
                              aria-label={`Role for ${m.email}`}
                              value={m.role}
                              className="h-8 w-32"
                              onChange={(e) =>
                                changeRole.mutate({
                                  userId: m.user_id,
                                  role: e.target.value as Role,
                                })
                              }
                            >
                              {assignable.map((r) => (
                                <option key={r} value={r}>
                                  {r[0]!.toUpperCase() + r.slice(1)}
                                </option>
                              ))}
                            </Select>
                          ) : (
                            <RoleBadge role={m.role} />
                          )}
                        </td>
                        <td className="px-5 py-3 text-muted">
                          {new Date(m.joined_at).toLocaleDateString()}
                        </td>
                        <td className="px-5 py-3 text-right">
                          {canEdit && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                if (window.confirm(`Remove ${m.email} from this organization?`))
                                  remove.mutate(m.user_id);
                              }}
                            >
                              Remove
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {isAdmin && (
          <Card>
            <CardHeader title="Pending invitations" />
            {invitations.isPending ? (
              <LoadingRows rows={2} />
            ) : invitations.data && invitations.data.data.length > 0 ? (
              <ul>
                {invitations.data.data.map((i) => (
                  <li
                    key={i.id}
                    className="flex items-center justify-between gap-3 border-t border-border px-5 py-3 text-sm first:border-t-0"
                  >
                    <div>
                      <span className="font-medium">{i.email}</span> <RoleBadge role={i.role} />
                      <div className="text-muted">
                        Expires {new Date(i.expires_at).toLocaleString()}
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => revoke.mutate(i.id)}
                      loading={revoke.isPending && revoke.variables === i.id}
                    >
                      Revoke
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState icon={Users} title="No pending invitations" />
            )}
          </Card>
        )}
      </div>
    </AppShell>
  );
}

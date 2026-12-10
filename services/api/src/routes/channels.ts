import { createRoute, z } from '@hono/zod-openapi';
import { encryptSecret, importSecretKey, isDiscordWebhookUrl, secretHint } from '@cloudpulse/core';
import { newRouter } from '../app';
import type { Tx } from '../lib/db';
import { requireRole } from '../lib/guards';
import { AppError } from '../lib/problem';
import { commonErrors, OrgIdParam, security } from './schemas';

const iso = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const Events = z.array(z.enum(['incident_opened', 'incident_resolved'])).min(1);

const ChannelSchema = z
  .object({
    id: z.string().uuid(),
    type: z.enum(['discord', 'telegram']),
    name: z.string(),
    enabled: z.boolean(),
    notify_on: z.array(z.string()),
    monitor_ids: z.array(z.string().uuid()).nullable(),
    secret_hint: z.string().nullable(),
    telegram_linked: z.boolean(),
    telegram_chat_title: z.string().nullable(),
    link_expires_at: z.string().nullable(),
    disabled_reason: z.string().nullable(),
    created_at: z.string(),
  })
  .openapi('NotificationChannel');

const DeliverySchema = z
  .object({
    id: z.number().int(),
    channel_id: z.string().uuid(),
    channel_name: z.string(),
    incident_id: z.string().uuid().nullable(),
    event: z.string(),
    status: z.enum(['pending', 'sending', 'sent', 'failed']),
    attempts: z.number().int(),
    last_error: z.string().nullable(),
    sent_at: z.string().nullable(),
    created_at: z.string(),
  })
  .openapi('NotificationDelivery');

const ChannelParams = OrgIdParam.extend({
  channelId: z
    .string()
    .uuid()
    .openapi({ param: { name: 'channelId', in: 'path' } }),
});

const LinkSchema = z.object({
  code: z.string(),
  command: z.string(),
  deep_link: z.string().nullable(),
  expires_in_s: z.number().int(),
});

function selectChannels(tx: Tx, orgId: string, id?: string) {
  return tx<z.infer<typeof ChannelSchema>[]>`
    select id, type, name, enabled, notify_on, monitor_ids, secret_hint, telegram_chat_id is not null as telegram_linked,
           telegram_chat_title, ${tx.unsafe(iso('link_expires_at'))} as link_expires_at, disabled_reason,
           ${tx.unsafe(iso('created_at'))} as created_at
    from public.notification_channels where org_id = ${orgId} ${id ? tx`and id = ${id}` : tx``}
    order by name`;
}

function link(code: string, bot: string | undefined) {
  return {
    code,
    command: `/start ${code}`,
    deep_link: bot ? `https://t.me/${bot}?start=${code}` : null,
    expires_in_s: 1800,
  };
}

async function encryptWebhook(key: string | undefined, url: string, orgId: string) {
  if (!key)
    throw new AppError(
      'INTERNAL',
      'Discord channels are not configured on this server (CHANNEL_SECRET_KEY missing).',
    );
  if (!isDiscordWebhookUrl(url)) {
    throw new AppError(
      'VALIDATION',
      'Paste a Discord webhook URL (https://discord.com/api/webhooks/…).',
      [{ path: 'webhook_url', message: 'Not a Discord webhook URL' }],
    );
  }
  return {
    ciphertext: await encryptSecret(await importSecretKey(key), url.trim(), orgId),
    hint: secretHint(url.trim()),
  };
}

export function channelRoutes() {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/channels',
      tags: ['Notifications'],
      summary: 'List notification channels (admin). Secrets are never returned.',
      security,
      request: { params: OrgIdParam },
      responses: {
        200: {
          description: 'Channels',
          content: { 'application/json': { schema: z.object({ data: z.array(ChannelSchema) }) } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const rows = await c
        .get('db')
        .asUser(c.get('user'), (tx) => selectChannels(tx, c.get('orgId')));
      return c.json({ data: [...rows] }, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/channels',
      tags: ['Notifications'],
      summary: 'Add a Discord webhook or a Telegram chat (admin)',
      description:
        'Discord webhook URLs are encrypted before they reach the database. Telegram returns a one-time code to send to the bot.',
      security,
      request: {
        params: OrgIdParam,
        body: {
          required: true,
          content: {
            'application/json': {
              schema: z.discriminatedUnion('type', [
                z.object({
                  type: z.literal('discord'),
                  name: z.string().trim().min(1).max(80),
                  webhook_url: z.string().max(300),
                  notify_on: Events.optional(),
                  monitor_ids: z.array(z.string().uuid()).max(50).nullable().optional(),
                }),
                z.object({
                  type: z.literal('telegram'),
                  name: z.string().trim().min(1).max(80),
                  notify_on: Events.optional(),
                  monitor_ids: z.array(z.string().uuid()).max(50).nullable().optional(),
                }),
              ]),
            },
          },
        },
      },
      responses: {
        201: {
          description: 'Created',
          content: {
            'application/json': {
              schema: z.object({ channel: ChannelSchema, telegram_link: LinkSchema.nullable() }),
            },
          },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const b = c.req.valid('json');
      const orgId = c.get('orgId');
      const secret =
        b.type === 'discord'
          ? await encryptWebhook(c.env.CHANNEL_SECRET_KEY, b.webhook_url, orgId)
          : null;
      const out = await c.get('db').asUser(c.get('user'), async (tx) => {
        const [created] = await tx<{ id: string; link_code: string | null }[]>`
          select * from app.create_channel(${orgId}, ${b.type}, ${b.name}, ${secret?.ciphertext ?? null}, ${secret?.hint ?? null},
                                           ${b.notify_on ?? null}, ${b.monitor_ids ?? null})`;
        const [ch] = await selectChannels(tx, orgId, created!.id);
        return {
          channel: ch!,
          telegram_link: created!.link_code
            ? link(created!.link_code, c.env.TELEGRAM_BOT_USERNAME)
            : null,
        };
      });
      return c.json(out, 201);
    },
  );

  r.openapi(
    createRoute({
      method: 'patch',
      path: '/orgs/{orgId}/channels/{channelId}',
      tags: ['Notifications'],
      summary: 'Update a channel (admin)',
      security,
      request: {
        params: ChannelParams,
        body: {
          required: true,
          content: {
            'application/json': {
              schema: z
                .object({
                  name: z.string().trim().min(1).max(80),
                  enabled: z.boolean(),
                  notify_on: Events,
                  monitor_ids: z.array(z.string().uuid()).max(50).nullable(),
                  webhook_url: z.string().max(300),
                })
                .partial(),
            },
          },
        },
      },
      responses: {
        200: { description: 'Updated', content: { 'application/json': { schema: ChannelSchema } } },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { channelId } = c.req.valid('param');
      const { webhook_url, ...rest } = c.req.valid('json');
      const spec: Record<string, unknown> = { ...rest };
      if (webhook_url !== undefined) {
        const s = await encryptWebhook(c.env.CHANNEL_SECRET_KEY, webhook_url, c.get('orgId'));
        spec.secret_ciphertext = s.ciphertext;
        spec.secret_hint = s.hint;
      }
      const ch = await c.get('db').asUser(c.get('user'), async (tx) => {
        await tx`select app.update_channel(${c.get('orgId')}, ${channelId}, ${tx.json(spec as never)})`;
        const [row] = await selectChannels(tx, c.get('orgId'), channelId);
        return row!;
      });
      return c.json(ch, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'delete',
      path: '/orgs/{orgId}/channels/{channelId}',
      tags: ['Notifications'],
      summary: 'Delete a channel (admin)',
      security,
      request: { params: ChannelParams },
      responses: { 204: { description: 'Deleted' }, ...commonErrors },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { channelId } = c.req.valid('param');
      await c
        .get('db')
        .asUser(
          c.get('user'),
          (tx) => tx`select app.delete_channel(${c.get('orgId')}, ${channelId})`,
        );
      return c.body(null, 204);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/channels/{channelId}/test',
      tags: ['Notifications'],
      summary: 'Queue a test message (admin, one per minute)',
      security,
      request: { params: ChannelParams },
      responses: { 202: { description: 'Queued; sent within about a minute' }, ...commonErrors },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { channelId } = c.req.valid('param');
      await c
        .get('db')
        .asUser(
          c.get('user'),
          (tx) => tx`select app.send_test_notification(${c.get('orgId')}, ${channelId})`,
        );
      return c.body(null, 202);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/channels/{channelId}/link-code',
      tags: ['Notifications'],
      summary: 'New Telegram link code (admin)',
      security,
      request: { params: ChannelParams },
      responses: {
        200: { description: 'Code', content: { 'application/json': { schema: LinkSchema } } },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { channelId } = c.req.valid('param');
      const [row] = await c
        .get('db')
        .asUser(
          c.get('user'),
          (tx) =>
            tx<
              { code: string }[]
            >`select app.new_telegram_link_code(${c.get('orgId')}, ${channelId}) as code`,
        );
      return c.json(link(row!.code, c.env.TELEGRAM_BOT_USERNAME), 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/deliveries',
      tags: ['Notifications'],
      summary: 'Delivery history, newest first (admin, 30 days)',
      security,
      request: {
        params: OrgIdParam,
        query: z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }),
      },
      responses: {
        200: {
          description: 'Deliveries',
          content: { 'application/json': { schema: z.object({ data: z.array(DeliverySchema) }) } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { limit } = c.req.valid('query');
      const rows = await c.get('db').asUser(
        c.get('user'),
        (tx) => tx<z.infer<typeof DeliverySchema>[]>`
          select d.id::int as id, d.channel_id, ch.name as channel_name, d.incident_id, d.event, d.status, d.attempts, d.last_error,
                 ${tx.unsafe(iso('d.sent_at'))} as sent_at, ${tx.unsafe(iso('d.created_at'))} as created_at
          from public.notification_deliveries d join public.notification_channels ch on ch.id = d.channel_id
          where d.org_id = ${c.get('orgId')}
          order by d.id desc limit ${limit}`,
      );
      return c.json({ data: [...rows] }, 200);
    },
  );

  return r;
}

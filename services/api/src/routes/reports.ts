import { createRoute, z } from '@hono/zod-openapi';
import { monthlyReportCsv, MONTH_RE, type MonthlyReport } from '@cloudpulse/shared';
import { newRouter } from '../app';
import { commonErrors, OrgIdParam, security } from './schemas';

const ReportRowSchema = z.object({
  monitor_id: z.string(),
  name: z.string(),
  type: z.string(),
  checks: z.number(),
  failures: z.number(),
  uptime_pct: z.number().nullable(),
  avg_ms: z.number().nullable(),
  max_ms: z.number().nullable(),
  incidents: z.number(),
  downtime_minutes: z.number(),
});

const MonthlyReportSchema = z
  .object({
    month: z.string(),
    period_start: z.string(),
    period_end: z.string(),
    generated_at: z.string(),
    complete: z.boolean(),
    monitors: z.array(ReportRowSchema),
  })
  .openapi('MonthlyReport');

const ReportQuery = z.object({
  month: z
    .string()
    .regex(MONTH_RE)
    .openapi({ param: { name: 'month', in: 'query' }, example: '2026-11' }),
  format: z
    .enum(['json', 'csv'])
    .default('json')
    .openapi({ param: { name: 'format', in: 'query' } }),
});

export function reportRoutes() {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/reports/monthly',
      tags: ['Reports'],
      summary: 'Monthly uptime report per monitor (JSON or CSV), UTC calendar month',
      security,
      request: { params: OrgIdParam, query: ReportQuery },
      responses: {
        200: {
          description: 'Report',
          content: {
            'application/json': { schema: MonthlyReportSchema },
            'text/csv': { schema: z.string() },
          },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      const { month, format } = c.req.valid('query');
      const [row] = await c
        .get('db')
        .asUser(
          c.get('user'),
          (tx) =>
            tx<
              { r: MonthlyReport }[]
            >`select app.get_monthly_report(${c.get('orgId')}, ${`${month}-01`}::date) as r`,
        );
      const report = row!.r;
      c.header('Cache-Control', 'private, no-store');
      if (format === 'csv') {
        c.header('Content-Type', 'text/csv; charset=utf-8');
        c.header(
          'Content-Disposition',
          `attachment; filename="cloudpulse-uptime-${report.month}.csv"`,
        );
        return c.body(monthlyReportCsv(report), 200);
      }
      return c.json(report, 200);
    },
  );

  return r;
}

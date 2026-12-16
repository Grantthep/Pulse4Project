import type { PublicStatus } from '@cloudpulse/shared';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { PublicStatusView } from '../../components/PublicStatusView';
import { api, ApiError, errorMessage } from '../../lib/api';

export { PublicStatusView, UptimeBars } from '../../components/PublicStatusView';

export function PublicStatusPage() {
  const { slug = '' } = useParams();
  const q = useQuery({
    queryKey: ['public-status', slug],
    queryFn: () => api<PublicStatus>(`/v1/public/status/${encodeURIComponent(slug)}`),
    refetchInterval: 60_000,
    retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2,
  });
  if (q.isPending) return <p className="p-10 text-center text-muted">Loading status…</p>;
  if (q.isError) {
    return (
      <p className="p-10 text-center text-muted">
        {q.error instanceof ApiError && q.error.status === 404
          ? 'There is no public status page at this address.'
          : errorMessage(q.error)}
      </p>
    );
  }
  return <PublicStatusView data={q.data} now={q.dataUpdatedAt} />;
}

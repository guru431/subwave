'use client';

import { adminJson, useAdminQuery, type AdminFetch } from '@/lib/admin-query';
import { fmtClock } from '@/lib/format';
import type { StationLocale } from '@/lib/types';
import { Modal } from '@/components/ui/modal';
import { ErrorState } from '@/components/ui/error-state';

interface AirTimelineData {
  showBoundaryAt: number | null;
  pendingJingles: string[];
  rows: {
    position: number;
    title?: string;
    artist?: string;
    startsAt: number | null;
    endsAt: number | null;
    pauseSeconds: number;
    bedSeconds: number;
    sent: boolean;
    request: boolean;
  }[];
}

export function AirTimeline({ open, onOpenChange, adminFetch, timezone, locale }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  adminFetch: AdminFetch;
  timezone?: string;
  locale?: StationLocale;
}) {
  const timeline = useAdminQuery<AirTimelineData>({
    key: ['dash', 'air-timeline'],
    adminFetch,
    enabled: open,
    request: (fetcher, signal) => adminJson(fetcher, '/dj/queue/timeline', undefined, signal),
    refetchInterval: 3000,
  });
  const boundary = timeline.data?.showBoundaryAt;
  const clock = (at: number) => fmtClock(at, timezone, locale);
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Upcoming broadcast" width={720}>
      {timeline.error && <ErrorState error={timeline.error.message} onRetry={() => void timeline.refetch()} />}
      {!timeline.data && !timeline.error && <p>Loading queue…</p>}
      {timeline.data && (
        <div className="space-y-3">
          {boundary != null && <p>Next programme boundary · {clock(boundary)}</p>}
          {timeline.data.pendingJingles.length > 0 && (
            <p>Waiting for a safe boundary · {timeline.data.pendingJingles.join(', ')}. These jingles may delay the estimates below.</p>
          )}
          {timeline.data.rows.length === 0 && <p>No tracks queued.</p>}
          <ol className="max-h-[55vh] overflow-auto">
            {timeline.data.rows.map(row => (
              <li key={row.position} className="border-b border-separator-soft py-2">
                {(row.pauseSeconds > 0 || row.bedSeconds > 0) && (
                  <p className="text-muted">
                    {row.pauseSeconds > 0 && `Spoken break · ${Math.round(row.pauseSeconds)} s`}
                    {row.pauseSeconds > 0 && row.bedSeconds > 0 && ' · '}
                    {row.bedSeconds > 0 && `Music bed · ${Math.round(row.bedSeconds)} s`}
                  </p>
                )}
                <p>{row.position}. {row.startsAt == null ? 'Time unknown' : `≈ ${clock(row.startsAt)}`} · {[row.artist, row.title].filter(Boolean).join(' — ')}</p>
                <p className="text-muted">
                  {row.sent ? 'Sent to mixer' : 'Awaiting mixer handoff'}
                  {row.request && ' · Request'}
                  {boundary != null && row.startsAt != null && row.startsAt >= boundary
                    ? ' · After programme boundary'
                    : boundary != null && row.endsAt != null && row.endsAt > boundary
                      ? ' · Runs past programme boundary' : ''}
                </p>
              </li>
            ))}
          </ol>
        </div>
      )}
    </Modal>
  );
}

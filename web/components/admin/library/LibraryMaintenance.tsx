'use client';

import { useState } from 'react';
import { adminJson, adminResponse, useAdminMutation, useAdminQuery } from '@/lib/admin-query';
import { errorMessage, notify } from '@/lib/notify';
import { Btn } from '../ui';
import { useLibrary } from './LibraryContext';
import { libraryKeys } from './queries';

interface Song { id: string; artist?: string | null; title?: string | null }
interface AffectedSong extends Song { newId: string | null; manualYear: boolean; manualTags: boolean; fullLoudness: boolean }
interface ReconcileState {
  status: 'idle' | 'running' | 'ready' | 'error';
  error?: string;
  report?: {
    live: number; moves: number; removals: number; manualYears: number; manualTags: number;
    fullLoudness: number; affected: AffectedSong[]; checkedAt: string;
  };
}
interface EmbeddingQueue {
  running: boolean;
  count: number;
  fullRebuild: boolean;
  estimatedBatches: number;
  changed: { count: number; examples: Song[] };
  missing: { count: number; examples: Song[] };
}

const RECONCILE = ['library', 'reconcile-preview'] as const;
const EMBEDDINGS = ['library', 'embedding-refresh'] as const;
const songLabel = (song: Song) => [song.artist, song.title].filter(Boolean).join(' — ') || song.id;

export function LibraryMaintenance({ busy, onReconcile }: { busy: boolean; onReconcile: () => void }) {
  const { adminFetch } = useLibrary();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [embeddingsOpen, setEmbeddingsOpen] = useState(false);
  const reconcile = useAdminQuery<ReconcileState>({
    key: RECONCILE, adminFetch, enabled: previewOpen,
    request: (fetcher, signal) => adminJson(fetcher, '/library/reconcile/preview', undefined, signal),
    refetchInterval: query => query.state.data?.status === 'running' ? 2000 : false,
  });
  const preview = useAdminMutation<ReconcileState, void>({
    adminFetch,
    request: (_args, fetcher) => adminJson(fetcher, '/library/reconcile/preview', { method: 'POST' }),
    onDone: async (data, _args, client) => {
      client.setQueryData(RECONCILE, data);
      await client.invalidateQueries({ queryKey: RECONCILE });
    },
  });
  const embeddings = useAdminQuery<EmbeddingQueue>({
    key: EMBEDDINGS, adminFetch, enabled: embeddingsOpen,
    request: (fetcher, signal) => adminJson(fetcher, '/library/embedding-refresh', undefined, signal),
    refetchInterval: query => query.state.data?.running ? 4000 : false,
  });
  const refresh = useAdminMutation<{ ok: boolean }, void>({
    adminFetch,
    request: (_args, fetcher) => adminJson(fetcher, '/library/embedding-refresh', { method: 'POST' }),
    onDone: async (_data, _args, client) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: EMBEDDINGS }),
        client.invalidateQueries({ queryKey: libraryKeys.tagger() }),
      ]);
    },
  });
  const download = async () => {
    try {
      // admin-query-imperative: reconcile-preview-download
      const response = await adminResponse(adminFetch, '/library/reconcile/preview?download=1');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = 'reconcile-preview.json';
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      notify.err(errorMessage(error));
    }
  };
  const report = reconcile.data?.report;
  const vectors = embeddings.data;
  return (
    <div className="space-y-3 border-t border-separator-soft px-4 py-3.5 text-[12px] sm:px-6">
      <div className="flex flex-wrap gap-2">
        <Btn sm disabled={busy || preview.isPending || reconcile.data?.status === 'running'} onClick={() => {
          setPreviewOpen(true);
          preview.mutate();
        }}>Preview reconciliation</Btn>
        <Btn sm onClick={() => setEmbeddingsOpen(open => !open)}>{embeddingsOpen ? 'Hide embedding queue' : 'Show embedding queue'}</Btn>
      </div>
      {previewOpen && (
        <section aria-label="Reconciliation preview" className="space-y-2">
          {(preview.isPending || reconcile.data?.status === 'running') && <p>Scanning the Navidrome catalogue…</p>}
          {(reconcile.error || reconcile.data?.error) && <p role="alert">{reconcile.error?.message || reconcile.data?.error}</p>}
          {report && !preview.isPending && (
            <>
              <p>{report.live} live · {report.moves} ID transfers · {report.removals} removals</p>
              <p>Among removals · {report.manualYears} manual years · {report.manualTags} manual tags · {report.fullLoudness} full loudness scans</p>
              <p>Checked {new Date(report.checkedAt).toLocaleString()}. Reconciliation checks the current catalogue again.</p>
              <ul className="max-h-44 overflow-auto">
                {report.affected.map(song => (
                  <li key={song.id}>
                    {songLabel(song)} · {song.newId ? 'ID transfer' : 'Remove'}
                    {song.manualYear && ' · manual year'}{song.manualTags && ' · manual tags'}{song.fullLoudness && ' · full loudness'}
                  </li>
                ))}
              </ul>
              <div className="flex gap-2">
                <Btn sm onClick={() => void download()}>Download affected tracks</Btn>
                <Btn sm disabled={busy} onClick={() => { onReconcile(); setPreviewOpen(false); }}>Run reconciliation</Btn>
              </div>
            </>
          )}
        </section>
      )}
      {embeddingsOpen && (
        <section aria-label="Embedding refresh queue" className="space-y-2">
          {embeddings.error && <p role="alert">{embeddings.error.message}</p>}
          {!vectors && !embeddings.error && <p>Checking the index…</p>}
          {vectors && (
            <>
              <p>{vectors.count} remaining · about {vectors.estimatedBatches} embedding batches</p>
              <p>Release year changed · {vectors.changed.count} {vectors.changed.examples.map(songLabel).join(' / ')}</p>
              <p>Tagged with no vector · {vectors.missing.count} {vectors.missing.examples.map(songLabel).join(' / ')}</p>
              {vectors.fullRebuild && <p>The embedding model changed. Rebuild the full index in Re-scan first.</p>}
              <Btn sm disabled={busy || refresh.isPending || vectors.running || vectors.fullRebuild || !vectors.count}
                onClick={() => refresh.mutate()}>{vectors.running ? 'Tagger running…' : 'Refresh this queue'}</Btn>
            </>
          )}
        </section>
      )}
    </div>
  );
}

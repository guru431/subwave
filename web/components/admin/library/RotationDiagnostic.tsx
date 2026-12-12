'use client';
import { useState } from 'react';
import { useLibrary } from './LibraryContext';
import { libraryKeys } from './queries';
import { adminJson, useAdminQuery } from '@/lib/admin-query';

interface Diagnostic {
  summary: string;
  shows: Array<{ id: string; name: string }>;
  checks: Array<{ code: string; state: string; text: string }>;
  warnings: string[];
  lastAired: { at: string | null; count: number };
  rules?: {
    rawGenres: string[] | null;
    effectiveGenres: string[];
    programmeGenres: string[];
    eraYear: number | null;
    yearSource: string | null;
    lengthSeconds: number | null;
    minSeconds: number | null;
    capSeconds: number | null;
  };
}

export function RotationDiagnostic({ id }: { id: string }) {
  const { adminFetch } = useLibrary();
  const [open, setOpen] = useState(false);
  const [showId, setShowId] = useState('');
  const [date, setDate] = useState('');
  const at = date && Number.isFinite(Date.parse(date)) ? new Date(date).toISOString() : '';
  const query = useAdminQuery<Diagnostic>({
    adminFetch, key: [...libraryKeys.rotation(id, showId), at], enabled: open, staleTime: 0,
    request: (fetcher, signal) => {
      const query = new URLSearchParams({ showId });
      if (at) query.set('at', at);
      return adminJson(fetcher, `/library/rotation/${encodeURIComponent(id)}?${query}`, undefined, signal);
    },
  });
  return <div className="text-xs">
    <button type="button" className="underline" aria-expanded={open} onClick={() => setOpen(v => !v)}>Почему не звучит?</button>
    {open && <div className="mt-2 space-y-2 break-words" aria-live="polite">
      <label>Шоу <select className="max-w-full" aria-label="Шоу для диагностики" value={showId} onChange={e => setShowId(e.target.value)}>
        <option value="">По расписанию</option>{query.data?.shows.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select></label>
      <label className="block">Время на этом устройстве <input type="datetime-local" value={date} onChange={event => {
        setDate(event.target.value);
        setShowId('');
      }} /></label>
      {query.isFetching && <p>Проверяем правила…</p>}
      {query.error && <p role="alert">Не удалось проверить: {query.error.message}</p>}
      {query.data && <><p>{query.data.summary}</p><ul className="list-inside list-disc">{query.data.checks.map(c => <li key={c.code}>{c.text}</li>)}</ul>
        {query.data.rules && <dl className="space-y-1">
          <div><dt className="inline font-bold">Жанры в коллекции</dt>{' '}<dd className="inline">{query.data.rules.rawGenres?.join(', ') || (query.data.rules.rawGenres ? 'нет тегов' : 'недоступны')}</dd></div>
          <div><dt className="inline font-bold">Жанры для отбора</dt>{' '}<dd className="inline">{query.data.rules.effectiveGenres.join(', ') || 'нет'}</dd></div>
          <div><dt className="inline font-bold">Жанры программы</dt>{' '}<dd className="inline">{query.data.rules.programmeGenres.join(', ') || 'без ограничения'}</dd></div>
          <div><dt className="inline font-bold">Год для отбора</dt>{' '}<dd className="inline">{query.data.rules.eraYear ?? 'неизвестен'} {query.data.rules.yearSource && `(${query.data.rules.yearSource})`}</dd></div>
          <div><dt className="inline font-bold">Длина</dt>{' '}<dd className="inline">{query.data.rules.lengthSeconds ?? '—'} с · минимум {query.data.rules.minSeconds ?? '—'} с · обрезка после {query.data.rules.capSeconds ?? '—'} с</dd></div>
        </dl>}
        <p>В журнале эфира: {query.data.lastAired.count}; последний выход: {query.data.lastAired.at || 'нет записи'}.</p>
        {query.data.warnings.map(w => <p key={w} className="text-muted">{w}</p>)}
        <button type="button" className="underline" onClick={() => { void query.refetch(); }}>Проверить снова</button></>}
    </div>}
  </div>;
}

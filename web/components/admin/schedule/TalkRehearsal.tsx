'use client';

import { useState, type FormEvent } from 'react';
import { adminJson, useAdminMutation, type AdminFetch } from '@/lib/admin-query';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { Input } from '@/components/ui/input';

interface Rehearsal {
  timezone: string;
  gates: { voice: boolean; audience: boolean; tokens: boolean };
  pending: string | null;
  minutes: {
    at: number;
    show: string | null;
    trackBoundary: boolean;
    events: { kind: string; outcome: string; reason?: string }[];
  }[];
}

export function TalkRehearsal({ adminFetch, timezone }: { adminFetch: AdminFetch; timezone: string }) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState('');
  const [hour, setHour] = useState('0');
  const [zone, setZone] = useState(timezone);
  const [tracks, setTracks] = useState('0,5,10,15,20,25,30,35,40,45,50,55');
  const [displayZone, setDisplayZone] = useState(timezone);
  const rehearse = useAdminMutation<Rehearsal, URLSearchParams>({
    adminFetch,
    request: (query, fetcher) => {
      // admin-query-imperative: talk-rehearsal
      return adminJson(fetcher, `/dj/talk-rehearsal?${query}`);
    },
    toastOnError: false,
  });
  const start = () => {
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
    }).formatToParts(now);
    const part = (key: string) => parts.find(item => item.type === key)?.value ?? '';
    setDate(`${part('year')}-${part('month')}-${part('day')}`);
    setHour(part('hour'));
    setZone(timezone);
    rehearse.reset();
    setOpen(true);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const requestedZone = zone.trim();
    const plannedTracks = tracks.split(',').map(value => value.trim()).filter(Boolean).join(',');
    setDisplayZone(requestedZone);
    rehearse.mutate(new URLSearchParams({
      hour: `${date}T${String(hour).padStart(2, '0')}:00`, timezone: requestedZone, tracks: plannedTracks,
    }));
  };
  return (
    <>
      <Button size="sm" onClick={start}>Rehearse talk</Button>
      <Modal open={open} onOpenChange={setOpen} title="Rehearse scheduled talk" width={720}>
        <form className="space-y-3" onSubmit={submit}>
          <div className="grid gap-2 sm:grid-cols-2">
            <label>Date<Input type="date" required value={date} onChange={event => setDate(event.target.value)} /></label>
            <label>Hour (0–23)<Input type="number" min={0} max={23} required value={hour} onChange={event => setHour(event.target.value)} /></label>
            <label>Time zone<Input required value={zone} onChange={event => setZone(event.target.value)} /></label>
            <label>Track start minutes<Input placeholder="0, 5, 10…" value={tracks} onChange={event => setTracks(event.target.value)} /></label>
          </div>
          <Button type="submit" disabled={rehearse.isPending}>{rehearse.isPending ? 'Calculating…' : 'Rehearse hour'}</Button>
          {rehearse.error && <p role="alert">{rehearse.error.message}</p>}
        </form>
        {rehearse.data && (
          <div className="mt-4 space-y-3 text-[12px]">
            <p>Skill schedules use {rehearse.data.timezone}. The rehearsal uses current voice, audience and budget settings.</p>
            <p>Voice {rehearse.data.gates.voice ? 'on' : 'off'} · Audience {rehearse.data.gates.audience ? 'present' : 'absent'} · Budget {rehearse.data.gates.tokens ? 'available' : 'spent'}</p>
            <ol className="max-h-[45vh] overflow-auto">
              {rehearse.data.minutes.map(row => (
                <li key={row.at} className="grid grid-cols-[7rem_1fr] border-b border-separator-soft py-2">
                  <span>{new Date(row.at).toLocaleTimeString([], {
                    timeZone: displayZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
                  })}{row.trackBoundary ? ' · Track' : ''}</span>
                  <div>
                    <p className="text-muted">{row.show ?? 'Default programming'}</p>
                    {row.events.map((event, index) => (
                      <p key={index}>{event.kind} · {event.outcome}{event.reason && ` · ${event.reason}`}</p>
                    ))}
                  </div>
                </li>
              ))}
            </ol>
            {rehearse.data.pending && <p>Waiting after the end of this hour · {rehearse.data.pending}</p>}
          </div>
        )}
      </Modal>
    </>
  );
}

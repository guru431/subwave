'use client';

// Listener likes (#991): on/off, the Navidrome star write-back, and whether the
// leaderboard steers the AI DJ.

import type { ChangeEvent } from 'react';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Card, Pill, Seg } from '../ui';
import { SectionHeader, SaveBar, type SectionProps, type LikesForm } from './shared';
import { Advanced } from './section-chrome';

export function LikesSection({ data, form, setForm, busy, saveSettings, fieldErrors }: SectionProps) {
  const lk = form.likes;
  const saved = data.values?.likes || {};

  const set = (patch: Partial<LikesForm>) =>
    setForm(f => ({ ...f, likes: { ...f.likes, ...patch } }));

  const maxTracks = lk.maxTracks.trim() ? Number(lk.maxTracks) : NaN;
  const windowDays = lk.windowDays.trim() ? Number(lk.windowDays) : NaN;
  const validMaxTracks = Number.isInteger(maxTracks) && maxTracks >= 1 && maxTracks <= 25;
  const validWindowDays = Number.isInteger(windowDays) && windowDays >= 0 && windowDays <= 365;

  const save = () => {
    if (!validMaxTracks || !validWindowDays) return;
    saveSettings({
      likes: {
        enabled: lk.enabled,
        starInNavidrome: lk.starInNavidrome,
        influenceDj: lk.influenceDj,
        maxTracks,
        windowDays,
      },
    });
  };

  return (
    <>
      <SectionHeader
        eyebrow="likes"
        title="The heart button: listeners tag tracks they love."
        sub={<>
          One tap on the player likes the track on air: it lands in Library →
          Tracks → Liked, optionally as a star in Navidrome (so it shows up in
          any Subsonic client&apos;s Starred view), and optionally as a preference
          signal for the AI DJ. No listener accounts. Duplicates are folded
          per airing by a hashed connection key; the raw IP is never stored.
          You can heart tracks yourself from any library row — your own heart
          never expires from the DJ influence window below.
        </>}
        metrics={[
          { n: saved.enabled === false ? 'off' : 'on', l: 'heart button', accent: saved.enabled !== false },
          { n: saved.starInNavidrome === false ? 'off' : 'on', l: 'navidrome star', accent: saved.starInNavidrome !== false },
          { n: saved.influenceDj ? 'on' : 'off', l: 'dj influence', accent: !!saved.influenceDj },
        ]}
      />

      <Card title="Heart button" sub="the listener-facing control on every player skin">
        <div className="grid gap-[18px]">
          <div className="field">
            <div className="flex items-center gap-2">
              <Label>Enabled</Label>
              {lk.enabled !== (saved.enabled ?? true) && <Pill tone="accent" dot>unsaved</Pill>}
            </div>
            <Seg
              value={lk.enabled ? 'on' : 'off'}
              onChange={v => set({ enabled: v === 'on' })}
              options={[{ id: 'off', label: 'Off' }, { id: 'on', label: 'On' }]}
            />
            <div className="field-hint">
              Off hides the heart on every skin and refuses <code>POST /like</code>.
              Existing like data is kept.
            </div>
          </div>

          <div className="field">
            <div className="flex items-center gap-2">
              <Label>Star in Navidrome</Label>
              {lk.starInNavidrome !== (saved.starInNavidrome ?? true) && <Pill tone="accent" dot>unsaved</Pill>}
            </div>
            <Seg
              value={lk.starInNavidrome ? 'on' : 'off'}
              onChange={v => set({ starInNavidrome: v === 'on' })}
              options={[{ id: 'off', label: 'Off' }, { id: 'on', label: 'On' }]}
            />
            <div className="field-hint">
              When on, every liked track is starred in Navidrome via the Subsonic
              API: one shared &quot;station favourites&quot; list any Subsonic client can
              see and build playlists from. Clearing likes never unstars;
              Navidrome stays the source of truth for its own stars. The one
              exception is un-hearting your own like in the library when no
              other likes remain — that toggles the star back off.
            </div>
          </div>
        </div>
      </Card>

      <Advanced note="how listener taste feeds back into track selection">
      <Card title="AI DJ influence" sub="feed listener taste back into track selection">
        <div className="grid gap-[18px]">
          <div className="field">
            <div className="flex items-center gap-2">
              <Label>Use likes to influence picks</Label>
              {lk.influenceDj !== !!saved.influenceDj && <Pill tone="accent" dot>unsaved</Pill>}
            </div>
            <Seg
              value={lk.influenceDj ? 'on' : 'off'}
              onChange={v => set({ influenceDj: v === 'on' })}
              options={[{ id: 'off', label: 'Off' }, { id: 'on', label: 'On' }]}
            />
            <div className="field-hint">
              When on, the most-liked tracks ride into both pick paths (the
              session DJ&apos;s prompt and the pool picker&apos;s candidate list) as a
              weighted preference signal (favour these and similar artists,
              genres, moods), never a hard playlist. Variety rules still apply.
            </div>
          </div>

          <div className="field">
            <div className="flex items-center gap-2">
              <Label htmlFor="likes-max-tracks">Tracks included</Label>
              {lk.maxTracks !== String(saved.maxTracks ?? 10) && <Pill tone="accent" dot>unsaved</Pill>}
            </div>
            <Input
              id="likes-max-tracks"
              type="number"
              min={1}
              max={25}
              value={lk.maxTracks}
              onChange={(e: ChangeEvent<HTMLInputElement>) => set({ maxTracks: e.target.value })}
              className="max-w-[120px]"
            />
            <div className="field-hint">How many top-liked tracks the DJ sees (1–25).</div>
          </div>

          <div className="field">
            <div className="flex items-center gap-2">
              <Label htmlFor="likes-window-days">Time window (days)</Label>
              {lk.windowDays !== String(saved.windowDays ?? 30) && <Pill tone="accent" dot>unsaved</Pill>}
            </div>
            <Input
              id="likes-window-days"
              type="number"
              min={0}
              max={365}
              value={lk.windowDays}
              onChange={(e: ChangeEvent<HTMLInputElement>) => set({ windowDays: e.target.value })}
              className="max-w-[120px]"
            />
            <div className="field-hint">
              Count likes from the last N days. <code>0</code> = all time.
            </div>
          </div>
        </div>
      </Card>
      </Advanced>

      <SaveBar
        note="Applies from the next pick, no restart needed."
        busy={busy}
        onSave={save}
        saveLabel="Save likes"
        errors={{
          ...fieldErrors,
          ...(!validMaxTracks && { 'likes.maxTracks': 'Enter a whole number from 1 to 25.' }),
          ...(!validWindowDays && { 'likes.windowDays': 'Enter a whole number from 0 to 365.' }),
        }}
        ownedKeys={['likes']}
      />
    </>
  );
}

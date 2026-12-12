// AI SDK tool library — wraps each on-offer skill's data tool (its tool.mjs)
// for the segment-director agent (skills/_agent.js) to call before deciding
// whether to air a between-track segment. The counterpart of the picker/ tool set
// (music discovery): that set lets the DJ agent explore the library, these let
// it look at the world.
//
// Built-in and custom skills run on identical footing: every cap that ships a
// `toolFn` (loaded from its directory's tool.mjs by skills/loader.js) gets one
// tool here, invoked as `toolFn(ctx, state, services, config, input)`:
//   ctx      — the moment ({ time, weather, festival, dominantMood, clock })
//   state    — dedup memory carried across ticks (seen headlines, last artist…)
//   services — the curated station facade (search, library, play log, feeds…)
//   config   — the skill's own frontmatter (e.g. news' feed / feedMaxItems)
//   input    — the agent's arguments for the skill's declared `inputs` params
//              (nullable strings; {} for the historical zero-arg tools)
//
// Every skill tool now lives in state/skills (built-ins seeded there on first
// boot), so all of them run behind a hard timeout + try/catch — a slow or
// throwing skill degrades to "no data" rather than hanging the tick. The
// network-heavy built-ins (web-search, news RSS, on-this-day) must finish within
// the timeout or that tick simply yields no segment. Station-provided network
// calls abort at the deadline. Custom work can observe services.signal.

import { tool } from 'ai';
import { z } from 'zod';
import { buildStationServices } from './station-services.js';

// `onResult(kind, data)` reports what each tool handed back, including the
// `{ error }` degradation. The forced segment path needs it because the AGENT
// calls the tool, not the caller: without it, "did this skill actually get
// anything to write from" could only be asserted in the prompt, and a model
// that speaks anyway would face no check (issue #1412). Optional — the
// autonomous director reads the same results in its own window and passes none.
export function buildSegmentTools(
  ctx: any,
  state: any,
  caps: any[],
  { onResult }: { onResult?: (kind: string, data: any) => void } = {},
) {
  const tools: any = {};

  for (const cap of caps as any[]) {
    if (typeof cap.toolFn !== 'function' || !cap.toolName) continue;
    // A skill's optional `inputs` export ({ name: description }) becomes
    // agent-steerable string parameters — nullable (required-but-null, the
    // same convention as the segment schema's sfx field, which small models
    // handle better than optional keys), so a model that passes null still
    // gets the skill's own default behaviour. No `inputs` → the historical
    // zero-arg tool.
    const shape: Record<string, any> = {};
    for (const [name, desc] of Object.entries(cap.toolInputs || {})) {
      shape[name] = z.string().nullable().describe(String(desc));
    }
    tools[cap.toolName] = tool({
      description: cap.toolDesc,
      inputSchema: z.object(shape),
      execute: async (input: any) => {
        let data: any;
        try {
          data = await runTool(cap, ctx, state, input || {});
        } catch (err: any) {
          data = { error: err?.message || String(err) };
        }
        // Reported inside execute, after the catch, so the observer sees the
        // degraded shape too — a tool that threw is exactly the case the
        // grounding check exists for. A throwing observer must not turn a
        // usable tool result into a tool error.
        try { onResult?.(cap.kind, data); } catch { /* observation is never fatal */ }
        return data;
      },
    });
  }

  return tools;
}

// Direct-call variant for the non-agentic segment path (pool mode, where the
// operator's model isn't trusted with tool loops): code invokes the chosen
// capability's data tool itself and inlines the result into a single
// structured-output prompt. Same timeout and same error-shape degradation as
// the agent-facing wrapper above, so a slow or throwing skill yields
// `{ error }` rather than hanging the tick. Inputs are the skill's own
// defaults ({} — the agent-steerable `inputs` params are a tool-loop nicety).
export async function fetchSegmentData(cap: any, ctx: any, state: any): Promise<any> {
  if (typeof cap?.toolFn !== 'function') return null;
  try {
    return await runTool(cap, ctx, state, {});
  } catch (err: any) {
    return { error: err?.message || String(err) };
  }
}

// The fetched tool data, rendered into the prompt. Compact but readable;
// capped so a fat feed can't crowd the system prompt out of a small context.
//
// Lives beside fetchSegmentData rather than in skills/_agent.ts because both
// code-driven (pool-mode) callers need it — the segment director and the
// co-hosted discussion path — and skills/cohosted.ts cannot import _agent.js
// without closing an eval-time cycle. _agent.ts re-exports it, so llm-bench
// and every other importer keep their existing path.
export function dataBlock(data: unknown) {
  if (data == null) return '';
  let body: string;
  try { body = JSON.stringify(data, null, 1); } catch { body = String(data); }
  if (body.length > 6000) body = body.slice(0, 6000) + '\n…(truncated)';
  return `\n\nSource data for this segment (write only from this and the current moment — do not invent facts):\n${body}`;
}

const TOOL_TIMEOUT_MS = 8_000;
// In-process custom JavaScript can keep working after the signal. Stop
// starting new work for that tool until its timed-out calls actually settle.
const unsettledTimeouts = new WeakMap<object, number>();

async function runTool(cap: any, ctx: any, state: any, input: any): Promise<any> {
  const toolFn = cap.toolFn;
  if (unsettledTimeouts.has(toolFn)) throw new Error('previous tool call is still running after timeout');

  const controller = new AbortController();
  let timedOut = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    deadline = setTimeout(() => {
      const error = new Error(`tool timed out after ${TOOL_TIMEOUT_MS}ms`);
      timedOut = true;
      unsettledTimeouts.set(toolFn, (unsettledTimeouts.get(toolFn) ?? 0) + 1);
      reject(error);
      controller.abort(error);
    }, TOOL_TIMEOUT_MS);
  });
  const work = Promise.resolve().then(() =>
    toolFn.call(cap, ctx, state, buildStationServices(controller.signal), cap.config, input)
  ).finally(() => {
    if (!timedOut) return;
    const remaining = (unsettledTimeouts.get(toolFn) ?? 1) - 1;
    if (remaining === 0) unsettledTimeouts.delete(toolFn);
    else unsettledTimeouts.set(toolFn, remaining);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(deadline);
  }
}

import { formatBytes, qualityLabel } from '../lib/format';
import type { HistoryItem } from '../lib/storage';
import { IconX, PlatformGlyph } from './icons';

function ago(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function HistoryList({ items, onOpen, onRemove }: { items: HistoryItem[]; onOpen: (h: HistoryItem) => void; onRemove: (h: HistoryItem) => void }) {
  if (items.length === 0) return null;
  return (
    <section aria-label="Recent downloads">
      <h2 className="label mb-2 px-1">Recent</h2>
      <ul className="panel divide-y divide-line/70 overflow-hidden">
        {items.map((h) => (
          <li key={h.key} className="flex items-center">
            <button type="button" onClick={() => onOpen(h)} className="flex min-w-0 flex-1 items-center gap-3 px-3 py-3 text-left active:bg-white/5">
              <span className={`grid size-8 shrink-0 place-items-center rounded-lg ring-1 ${h.status === 'ready' ? 'text-purple ring-purple/40' : 'text-bad ring-bad/40'}`}>
                <PlatformGlyph platform={h.platform} className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-ink">{h.title || h.url}</span>
                <span className="readout block truncate text-[11px] text-dim">
                  {h.status === 'ready' && h.width && h.height ? `${qualityLabel(h.width, h.height)} · ${formatBytes(h.sizeBytes)}` : (h.error ?? 'failed')}
                  {' · '}
                  {ago(h.at)}
                </span>
              </span>
            </button>
            <button type="button" onClick={() => onRemove(h)} className="grid size-11 shrink-0 place-items-center text-dim active:text-ink" aria-label="Remove from history">
              <IconX width={16} height={16} />
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-2 px-1 text-[11px] text-dim">Tap an item to prepare it again. History stays on this device only.</p>
    </section>
  );
}

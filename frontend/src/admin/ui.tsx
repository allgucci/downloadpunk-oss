import { useEffect, useState, type ReactNode } from 'react';
import type { RangePreset, RangeQuery } from './adminApi';
import { errorMessage, fmtInt, inputClass } from './format';
import type { Loadable } from './useLoad';

export function DataState<T>({ state, empty, children, onRetry }: { state: Loadable<T>; empty?: (d: T) => boolean; children: (d: T) => ReactNode; onRetry?: () => void }) {
  if (state.status === 'error' && state.data === undefined) return <ErrorState message={state.error} onRetry={onRetry} />;
  if (state.data === undefined) return <LoadingState />;
  return (
    <div className={state.status === 'loading' ? 'opacity-60 transition-opacity' : 'transition-opacity'} aria-busy={state.status === 'loading'}>
      {state.status === 'error' && <ErrorState message={state.error} onRetry={onRetry} compact />}
      {empty?.(state.data) ? <EmptyState /> : children(state.data)}
    </div>
  );
}

export function LoadingState({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="grid place-items-center py-16 text-sm text-muted" role="status">
      <span className="flex items-center gap-3">
        <span className="size-4 animate-spin-slow rounded-full border-2 border-line border-t-cyan" aria-hidden="true" />
        {label}
      </span>
    </div>
  );
}

export function EmptyState({ message = 'Nothing here yet.' }: { message?: string }) {
  return <p className="py-10 text-center text-sm text-dim">{message}</p>;
}

export function ErrorState({ message, onRetry, compact }: { message: string; onRetry?: () => void; compact?: boolean }) {
  return (
    <div role="alert" className={`flex flex-wrap items-center justify-between gap-3 rounded-xl bg-bad/10 px-4 text-sm text-bad ring-1 ring-bad/40 ${compact ? 'mb-3 py-2' : 'my-6 py-4'}`}>
      <span>{message}</span>
      {onRetry && (
        <button type="button" className="btn btn-ghost px-3 py-1.5 text-[0.7rem]" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

// ---- Layout pieces -----------------------------------------------------------------------------------------------
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="font-display text-lg font-bold tracking-[0.12em] text-ink uppercase">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, children, className = '', actions }: { title?: string; children: ReactNode; className?: string; actions?: ReactNode }) {
  return (
    <section className={`panel min-w-0 p-4 ${className}`}>
      {(title || actions) && (
        <div className="mb-3 flex items-center justify-between gap-3">
          {title && <h2 className="label">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'ok' | 'bad' | 'warn' }) {
  const color = tone === 'ok' ? 'text-ok' : tone === 'bad' ? 'text-bad' : tone === 'warn' ? 'text-warn' : 'text-ink';
  return (
    <div className="panel min-w-0 p-3.5">
      <p className="label leading-snug">{label}</p>
      <p className={`readout mt-1.5 truncate text-xl font-semibold ${color}`}>{value}</p>
      {hint && <p className="mt-1 text-[11px] leading-snug text-dim">{hint}</p>}
    </div>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    active: 'bg-ok/10 text-ok ring-ok/40',
    succeeded: 'bg-ok/10 text-ok ring-ok/40',
    delivered: 'bg-ok/10 text-ok ring-ok/40',
    disabled: 'bg-warn/10 text-warn ring-warn/40',
    partial: 'bg-warn/10 text-warn ring-warn/40',
    cancelled: 'bg-white/5 text-muted ring-line',
    'not-transferred': 'bg-white/5 text-muted ring-line',
    queued: 'bg-cyan/10 text-cyan ring-cyan/40',
    running: 'bg-cyan/10 text-cyan ring-cyan/40',
    failed: 'bg-bad/10 text-bad ring-bad/40',
    interrupted: 'bg-bad/10 text-bad ring-bad/40',
    admin: 'bg-magenta/10 text-magenta ring-magenta/40',
  };
  const text: Record<string, string> = { 'not-transferred': 'not transferred', admin: 'administrator' };
  return <span className={`readout inline-flex rounded-md px-1.5 py-0.5 text-[10px] uppercase ring-1 ${map[status] ?? 'bg-white/5 text-muted ring-line'}`}>{text[status] ?? status}</span>;
}


const PRESETS: [RangePreset, string][] = [
  ['today', 'Today'],
  ['7d', '7 days'],
  ['30d', '30 days'],
  ['month', 'This month'],
  ['all', 'All time'],
  ['custom', 'Custom'],
];

export function RangePicker({ value, onChange }: { value: RangeQuery; onChange: (r: RangeQuery) => void }) {
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  const [from, setFrom] = useState(value.from ?? today);
  const [to, setTo] = useState(value.to ?? today);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex flex-wrap gap-1 rounded-xl bg-void/70 p-1 ring-1 ring-line" role="group" aria-label="Date range">
        {PRESETS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={value.range === key}
            onClick={() => onChange(key === 'custom' ? { range: 'custom', from, to } : { range: key })}
            className={`rounded-lg px-2.5 py-1.5 text-xs transition ${value.range === key ? 'bg-magenta/20 text-ink ring-1 ring-magenta' : 'text-muted hover:text-ink'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {value.range === 'custom' && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            onChange({ range: 'custom', from, to });
          }}
        >
          <input type="date" aria-label="From" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={`${inputClass} w-auto`} />
          <span className="text-dim">–</span>
          <input type="date" aria-label="To" value={to} min={from} onChange={(e) => setTo(e.target.value)} className={`${inputClass} w-auto`} />
          <button type="submit" className="btn btn-ghost px-3 py-2 text-[0.7rem]">
            Apply
          </button>
        </form>
      )}
    </div>
  );
}

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return <p className="mt-3 text-xs text-dim">{fmtInt(total)} total</p>;
  return (
    <div className="mt-3 flex items-center justify-between gap-3 text-xs text-muted">
      <span>
        {fmtInt((page - 1) * pageSize + 1)}–{fmtInt(Math.min(total, page * pageSize))} of {fmtInt(total)}
      </span>
      <div className="flex gap-2">
        <button type="button" className="btn btn-ghost px-3 py-1.5 text-[0.7rem]" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Previous
        </button>
        <button type="button" className="btn btn-ghost px-3 py-1.5 text-[0.7rem]" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          Next
        </button>
      </div>
    </div>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <div className="panel w-full max-w-md animate-rise bg-deep p-5" onClick={(e) => e.stopPropagation()}>
        <h2 className="mb-4 font-display text-sm font-bold tracking-[0.16em] uppercase">{title}</h2>
        {children}
      </div>
    </div>
  );
}

/** Confirmation for destructive actions. The action runs only after an explicit second tap. */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  danger,
  onConfirm,
  onClose,
}: {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal title={title} onClose={busy ? () => undefined : onClose}>
      <div className="text-sm leading-relaxed text-muted">{message}</div>
      {error && <ErrorState message={error} compact />}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="btn btn-ghost px-4 py-2 text-[0.72rem]" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          disabled={busy}
          className={`btn px-4 py-2 text-[0.72rem] ${danger ? 'bg-bad/20 text-bad ring-1 ring-bad' : 'btn-primary'}`}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await onConfirm();
              onClose();
            } catch (err) {
              setError(errorMessage(err));
              setBusy(false);
            }
          }}
        >
          {busy ? 'Working…' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="block">
      <span className="label mb-1.5 block">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] leading-snug text-dim">{hint}</span>}
    </label>
  );
}

export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-cyan underline decoration-cyan/40 underline-offset-2 hover:decoration-cyan">
      {children} ↗
    </a>
  );
}

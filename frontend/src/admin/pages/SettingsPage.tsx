import { useState, type FormEvent } from 'react';
import { useAdmin } from '../AdminApp';
import type { GlobalLimits, Links, Settings } from '../adminApi';
import { errorMessage, fmtData, inputClass } from '../format';
import { Card, DataState, ErrorState, ExternalLink, Field, PageHeader } from '../ui';
import { useLoad } from '../useLoad';

const ZONES = (() => {
  try {
    return ['UTC', ...Intl.supportedValuesOf('timeZone').filter((z) => z !== 'UTC')];
  } catch {
    return ['UTC', 'Europe/London'];
  }
})();

export function SettingsPage() {
  const { api } = useAdmin();
  const [state, reload] = useLoad(() => api.settings(), [api]);
  return (
    <>
      <PageHeader title="Settings" />
      <DataState state={state} onRetry={reload}>
        {(d) => (
          <div className="grid gap-4 lg:grid-cols-2">
            <SettingsForm initial={d.settings} onSaved={reload} />
            <GlobalLimitsCard limits={d.limits} />
            <LinksCard links={d.links} />
          </div>
        )}
      </DataState>
    </>
  );
}

function SettingsForm({ initial, onSaved }: { initial: Settings; onSaved: () => void }) {
  const { api } = useAdmin();
  const [price, setPrice] = useState(String(initial.egressPriceUsdPerGb));
  const [tz, setTz] = useState(initial.reportingTimezone);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await api.updateSettings({ egressPriceUsdPerGb: Number(price), reportingTimezone: tz });
      setSaved(true);
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Reporting">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Network egress price (USD per GB)" hint="Used only for the estimated cost figures. Default $0.05/GB: Railway’s published network egress rate (verified 28 Nov 2026).">
          <input type="number" min={0} max={10} step="0.001" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} className={inputClass} />
        </Field>
        <Field label="Reporting time zone" hint="Defines “today” and “this month” on the dashboard and when daily and monthly user limits reset.">
          <select value={tz} onChange={(e) => setTz(e.target.value)} className={inputClass}>
            {ZONES.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </Field>
        {error && <ErrorState message={error} compact />}
        {saved && (
          <p role="status" className="text-sm text-ok">
            Settings saved.
          </p>
        )}
        <div className="flex justify-end">
          <button type="submit" className="btn btn-primary px-4 py-2 text-[0.72rem]" disabled={busy}>
            {busy ? 'Saving…' : 'Save settings'}
          </button>
        </div>
      </form>
    </Card>
  );
}

function GlobalLimitsCard({ limits }: { limits: GlobalLimits }) {
  const rows: [string, string][] = [
    ['Videos prepared at the same time (all users)', String(limits.maxConcurrentJobs)],
    ['Queued videos (all users)', String(limits.maxQueuedJobs)],
    ['Largest video', fmtData(limits.maxFileSizeBytes)],
    ['Time limit per video', `${limits.jobTimeoutSec} s`],
    ['Prepared files deleted after', `${limits.fileTtlMin} min`],
    ['Longest X video', `${Math.round(limits.maxXVideoDurationSec / 60)} min`],
    ['App sign-in lasts', `${limits.appSessionTtlDays} days`],
    ['Admin portal sign-in lasts', `${limits.adminSessionTtlHours} h`],
  ];
  return (
    <Card title="Application-wide protections">
      <p className="mb-3 text-xs text-dim">Always active for every account, in addition to any per-user limits. Changed with Railway variables.</p>
      <dl className="space-y-1.5 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3">
            <dt className="text-muted">{k}</dt>
            <dd className="readout text-ink">{v}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function LinksCard({ links }: { links: Links }) {
  return (
    <Card title="Provider dashboards">
      <p className="mb-3 text-xs text-dim">Actual bills and provider-level usage. DownloadPunk’s per-user figures are application-level estimates and never replace these.</p>
      <ul className="space-y-2 text-sm">
        <li>
          <ExternalLink href={links.railwayUsage}>Railway usage</ExternalLink>
        </li>
        {links.railwayProject && (
          <li>
            <ExternalLink href={links.railwayProject}>Railway project (API and database)</ExternalLink>
          </li>
        )}
        <li>
          <ExternalLink href={links.vercelUsage}>Vercel usage</ExternalLink>
        </li>
      </ul>
    </Card>
  );
}

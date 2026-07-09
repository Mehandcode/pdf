import type { EntitlementsDTO } from '@pdfsuite/shared';

function Meter({ label, used, max }: { label: string; used: number; max: number }): JSX.Element {
  const unlimited = max === -1;
  const pct = unlimited ? 0 : Math.min(100, max === 0 ? 100 : (used / max) * 100);
  return (
    <div className="meter">
      <div className="meter-label">
        <span>{label}</span>
        <span>{unlimited ? `${used} / ∞` : `${used} / ${max}`}</span>
      </div>
      <div className="meter-track">
        <div className="meter-fill" style={{ width: unlimited ? '6%' : `${pct}%` }} />
      </div>
    </div>
  );
}

export function UsageMeters({ entitlements }: { entitlements: EntitlementsDTO }): JSX.Element {
  const { limits, usage } = entitlements;
  return (
    <div className="usage-meters">
      <Meter label="Projects" used={usage.projects} max={limits.maxProjects} />
      <Meter label="Exports this month" used={usage.exportsThisPeriod} max={limits.exportsPerMonth} />
      <Meter
        label="Comparisons this month"
        used={usage.comparisonsThisPeriod}
        max={limits.comparisonsPerMonth}
      />
      <Meter
        label="Aggressive compressions this month"
        used={usage.compressionsThisPeriod}
        max={limits.compressionsPerMonth}
      />
      <Meter label="OCR pages this month" used={usage.ocrPagesThisPeriod} max={limits.ocrPagesPerMonth} />
    </div>
  );
}

export function Meter({
  spentPaise,
  budgetPaise,
  usualPaise,
}: {
  spentPaise: number;
  budgetPaise: number;
  usualPaise?: number;
}) {
  const pct = (v: number) => (budgetPaise > 0 ? Math.min(100, Math.max(0, (v / budgetPaise) * 100)) : v > 0 ? 100 : 0);
  return (
    <div className="meter" role="img" aria-label="Spent against budget">
      <i className={spentPaise > budgetPaise ? "over" : undefined} style={{ width: `${pct(spentPaise)}%` }} />
      {usualPaise != null && <u style={{ left: `${pct(usualPaise)}%` }} />}
    </div>
  );
}

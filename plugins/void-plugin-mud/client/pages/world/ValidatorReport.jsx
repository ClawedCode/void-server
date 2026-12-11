import { issuesByGroup, pointerLabel } from '../../lib/worldLab';

const SEVERITY_BADGE = { error: 'badge-danger', warning: 'badge-warning' };

// World validator report: counts, then one collapsible group per rule (errors open)
export default function ValidatorReport({ report, testId = 'world-report' }) {
  if (!report) return null;
  const groups = issuesByGroup(report);
  return (
    <div className="space-y-2" data-testid={testId}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className={`badge ${report.counts.error ? 'badge-danger' : 'badge-success'}`}>
          {report.counts.error} error{report.counts.error === 1 ? '' : 's'}
        </span>
        <span className={`badge ${report.counts.warning ? 'badge-warning' : 'badge-secondary'}`}>
          {report.counts.warning} warning{report.counts.warning === 1 ? '' : 's'}
        </span>
      </div>
      {groups.length === 0 && <p className="text-sm text-success">No issues found.</p>}
      {groups.map(group => (
        <details
          key={group.code}
          open={group.severity === 'error'}
          className="rounded border border-border p-2"
          data-testid={`report-group-${group.code}`}
        >
          <summary className="cursor-pointer text-sm flex flex-wrap items-center gap-2">
            <span className={`badge ${SEVERITY_BADGE[group.severity]}`}>{group.severity}</span>
            <span className="font-medium text-text-primary">{group.title}</span>
            <span className="font-mono text-xs text-text-tertiary">
              {group.code} · {group.count}
            </span>
          </summary>
          <ul className="mt-2 space-y-1 text-sm">
            {group.issues.map((issue, i) => (
              <li key={i} className="text-text-secondary">
                <span className="font-mono text-xs text-text-tertiary mr-2">{pointerLabel(issue.pointer)}</span>
                {issue.message}
              </li>
            ))}
          </ul>
        </details>
      ))}
    </div>
  );
}

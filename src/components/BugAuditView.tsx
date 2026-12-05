import { useMemo, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { AUDITED_BUGS, type BugSeverity } from '../data/bugAuditReport';
import { CodeBlock } from './CodeBlock';

interface BugAuditViewProps {
  onOpenFixedFile: (fileId: string) => void;
}

type FilterOption = 'All' | BugSeverity;

const FILTERS: FilterOption[] = [
  'All',
  'Critical Crash',
  'Memory Leak',
  'Build Error',
  'UX / Logic',
];

function severityTextColor(severity: BugSeverity): string {
  switch (severity) {
    case 'Critical Crash':
      return 'text-[#F87171]';
    case 'Memory Leak':
      return 'text-[#FDBA74]';
    case 'Build Error':
      return 'text-[#F5C400]';
    case 'UX / Logic':
      return 'text-[#93C5FD]';
  }
}

export function BugAuditView({ onOpenFixedFile }: BugAuditViewProps) {
  const [filter, setFilter] = useState<FilterOption>('All');

  const counts = useMemo(() => {
    const map: Record<FilterOption, number> = {
      All: AUDITED_BUGS.length,
      'Critical Crash': 0,
      'Memory Leak': 0,
      'Build Error': 0,
      'UX / Logic': 0,
    };
    for (const bug of AUDITED_BUGS) {
      map[bug.severity] += 1;
    }
    return map;
  }, []);

  const visibleBugs = useMemo(
    () => (filter === 'All' ? AUDITED_BUGS : AUDITED_BUGS.filter((b) => b.severity === filter)),
    [filter]
  );

  return (
    <div className="mx-auto max-w-[1320px] px-4 sm:px-6 pt-5 pb-24 md:pb-12">
      <div className="mb-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="font-display text-2xl sm:text-[28px] font-bold tracking-tight text-[#F3F5F8]">
            Repository Bug Audit
          </h1>
          <p className="mt-1 text-sm text-[#9BA3B0]">
            Direct analysis of ruthek11/Blind_app_2 · 12 verified stability, build, memory, and audio defects resolved
          </p>
        </div>

        {/* Clean segmented filter tabs */}
        <div
          role="tablist"
          aria-label="Filter bugs by severity"
          className="inline-flex flex-wrap gap-1 rounded-lg border border-[#262B34] bg-[#14171C] p-1 self-start md:self-auto"
        >
          {FILTERS.map((opt) => {
            const active = filter === opt;
            return (
              <button
                key={opt}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(opt)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums cursor-pointer ${
                  active
                    ? 'bg-[#F5C400] text-[#0B0D10] font-semibold'
                    : 'text-[#9BA3B0] hover:text-[#F3F5F8]'
                }`}
              >
                {opt} ({counts[opt]})
              </button>
            );
          })}
        </div>
      </div>

      {/* Quiet summary metric strip */}
      <div className="mb-8 grid grid-cols-2 gap-4 border-y border-[#262B34] py-4 sm:grid-cols-4">
        <div>
          <div className="font-mono text-2xl font-bold text-[#F87171] tabular-nums">
            {counts['Critical Crash']}
          </div>
          <div className="text-xs text-[#9BA3B0] mt-0.5">Critical crashes fixed</div>
        </div>
        <div>
          <div className="font-mono text-2xl font-bold text-[#FDBA74] tabular-nums">
            {counts['Memory Leak']}
          </div>
          <div className="text-xs text-[#9BA3B0] mt-0.5">Memory &amp; socket leaks</div>
        </div>
        <div>
          <div className="font-mono text-2xl font-bold text-[#F5C400] tabular-nums">
            {counts['Build Error']}
          </div>
          <div className="text-xs text-[#9BA3B0] mt-0.5">Gradle &amp; package errors</div>
        </div>
        <div>
          <div className="font-mono text-2xl font-bold text-[#4ADE80] tabular-nums">
            643 → 8
          </div>
          <div className="text-xs text-[#9BA3B0] mt-0.5">Monolith lines → Kotlin modules</div>
        </div>
      </div>

      {/* Audited bug list with Before/After diffs */}
      <div className="space-y-5">
        {visibleBugs.map((bug) => (
          <article
            key={bug.id}
            className="rounded-xl border border-[#262B34] bg-[#14171C] overflow-hidden"
          >
            <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1 max-w-3xl">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className={`font-semibold ${severityTextColor(bug.severity)}`}>
                    {bug.severity}
                  </span>
                  <span aria-hidden="true" className="text-[#5C6473]">·</span>
                  <span className="font-mono text-[#9BA3B0]">{bug.originalLocation}</span>
                </div>
                <h2 className="font-display text-lg font-bold text-[#F3F5F8]">
                  {bug.index}. {bug.title}
                </h2>
                <p className="text-sm text-[#CBD5E1] leading-relaxed">{bug.summary}</p>
              </div>

              <button
                type="button"
                onClick={() => onOpenFixedFile(bug.targetFileId)}
                className="inline-flex items-center gap-1.5 self-start rounded-lg border border-[#373E4B] bg-[#1B1F26] px-3 py-1.5 text-xs font-medium text-[#F5C400] hover:border-[#F5C400] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>Open {bug.targetFileName}</span>
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="grid grid-cols-1 border-t border-[#262B34] md:grid-cols-2 md:divide-x md:divide-[#262B34]">
              <div className="bg-[#180E10] py-2.5">
                <div className="px-3 pb-1.5 text-[11px] font-medium text-[#F87171]">
                  Before (Blind_app_2)
                </div>
                <CodeBlock code={bug.beforeSnippet} language="kotlin" compact />
              </div>
              <div className="bg-[#0C1611] py-2.5 border-t border-[#262B34] md:border-t-0">
                <div className="px-3 pb-1.5 text-[11px] font-medium text-[#4ADE80]">
                  After (Refactored)
                </div>
                <CodeBlock code={bug.afterSnippet} language="kotlin" compact />
              </div>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

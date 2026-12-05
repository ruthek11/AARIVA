import { Download, Eye, FileCode2, ShieldAlert, Wrench } from 'lucide-react';

export type AppTab = 'live' | 'code' | 'audit' | 'setup';

interface TopNavProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  onDownloadZip: () => void;
}

const NAV_ITEMS: { id: AppTab; label: string; shortLabel: string; icon: typeof Eye }[] = [
  { id: 'live', label: 'Live Vision', shortLabel: 'Vision', icon: Eye },
  { id: 'code', label: 'Android Code', shortLabel: 'Code', icon: FileCode2 },
  { id: 'audit', label: 'Bug Audit', shortLabel: 'Audit', icon: ShieldAlert },
  { id: 'setup', label: 'Setup', shortLabel: 'Setup', icon: Wrench },
];

export function TopNav({ activeTab, onSelectTab, onDownloadZip }: TopNavProps) {
  return (
    <>
      <header className="sticky top-0 z-30 h-[52px] md:h-14 border-b border-[#262B34] bg-[#0B0D10]/95 backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-[1320px] items-center justify-between gap-8 px-4 sm:px-6">
          {/* Zone 1: Single wordmark text element */}
          <button
            type="button"
            onClick={() => onSelectTab('live')}
            className="font-display text-lg font-bold tracking-tight text-[#F3F5F8] hover:text-[#F5C400] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            OptiGuide
          </button>

          {/* Zone 2: 4 concise single-line text navigation links */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-7 h-full"
          >
            {NAV_ITEMS.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectTab(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`relative h-full inline-flex items-center text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive
                      ? 'text-[#F5C400]'
                      : 'text-[#9BA3B0] hover:text-[#F3F5F8]'
                  }`}
                >
                  {item.label}
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#F5C400]"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single primary action button */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={onDownloadZip}
              className="inline-flex items-center gap-2 rounded-lg bg-[#F5C400] px-3.5 py-2 text-xs sm:text-sm font-semibold text-[#0B0D10] hover:bg-[#FFD21F] active:scale-[0.98] transition-all whitespace-nowrap shrink-0 min-h-[36px] cursor-pointer"
            >
              <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Download ZIP</span>
            </button>
          </div>
        </div>
      </header>

      {/* Mobile bottom thumb-zone tab bar (56px + 52px header = 108px / 844px = 12.8%, under 15% cap) */}
      <nav
        aria-label="Mobile navigation"
        className="fixed bottom-0 left-0 right-0 z-40 grid h-[56px] grid-cols-4 border-t border-[#262B34] bg-[#0B0D10]/95 backdrop-blur-md md:hidden"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                isActive ? 'text-[#F5C400]' : 'text-[#9BA3B0]'
              }`}
            >
              <Icon className="h-[19px] w-[19px]" aria-hidden="true" />
              <span className="whitespace-nowrap leading-none">{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>
    </>
  );
}

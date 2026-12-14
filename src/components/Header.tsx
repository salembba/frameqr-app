import { Plus } from 'lucide-react';
import type { ReactNode } from 'react';

export type MainTab = 'upload' | 'website-qr' | 'manage';

interface HeaderProps {
  onNavigateHome: () => void;
  showNav?: boolean;
  activeTab?: MainTab;
  onSelectTab?: (tab: MainTab) => void;
  showNewUploadAction?: boolean;
  rightSlot?: ReactNode;
  compact?: boolean;
}

export function Header({
  onNavigateHome,
  showNav = false,
  activeTab = 'upload',
  onSelectTab,
  showNewUploadAction = false,
  rightSlot,
  compact = false,
}: HeaderProps) {
  return (
    <header className="w-full border-b border-[#1f2b25]">
      <div
        className={`mx-auto flex w-full items-center justify-between gap-4 sm:gap-8 px-4 sm:px-8 ${
          compact ? 'max-w-6xl h-16' : 'max-w-5xl h-16 sm:h-[72px]'
        }`}
      >
        {/* Zone 1: Brand wordmark */}
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            onNavigateHome();
          }}
          className="inline-flex items-center gap-2.5 text-[#f3f7f5] hover:text-[#34d399] transition-colors whitespace-nowrap shrink-0"
          aria-label="FrameQR الصفحة الرئيسية"
        >
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            className="text-[#10b981] shrink-0"
          >
            <path
              d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <rect x="8.5" y="8.5" width="7" height="7" rx="1.25" fill="currentColor" />
          </svg>
          <span className="font-display text-[17px] font-semibold tracking-tight" dir="ltr">
            FrameQR
          </span>
        </a>

        {/* Zone 2: Clean 3-tab primary navigation (hidden on /v/:id viewer pages) */}
        {showNav && onSelectTab && (
          <nav aria-label="التنقل الرئيسي" className="flex items-center gap-4 sm:gap-7 overflow-x-auto">
            <button
              type="button"
              onClick={() => onSelectTab('upload')}
              className={`relative py-2 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'upload'
                  ? 'text-[#f3f7f5]'
                  : 'text-[#9fb0a7] hover:text-[#f3f7f5]'
              }`}
            >
              <span>رفع الوسائط</span>
              {activeTab === 'upload' && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 -bottom-[1px] h-[2px] rounded-full bg-[#10b981]"
                />
              )}
            </button>

            <button
              type="button"
              onClick={() => onSelectTab('website-qr')}
              className={`relative py-2 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'website-qr'
                  ? 'text-[#f3f7f5]'
                  : 'text-[#9fb0a7] hover:text-[#f3f7f5]'
              }`}
            >
              <span className="hidden sm:inline">مولّد QR للروابط</span>
              <span className="sm:hidden">مولّد QR</span>
              {activeTab === 'website-qr' && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 -bottom-[1px] h-[2px] rounded-full bg-[#10b981]"
                />
              )}
            </button>

            <button
              type="button"
              onClick={() => onSelectTab('manage')}
              className={`relative py-2 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'manage'
                  ? 'text-[#f3f7f5]'
                  : 'text-[#9fb0a7] hover:text-[#f3f7f5]'
              }`}
            >
              <span className="hidden sm:inline">إدارة الروابط والأكواد</span>
              <span className="sm:hidden">روابطي</span>
              {activeTab === 'manage' && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 -bottom-[1px] h-[2px] rounded-full bg-[#10b981]"
                />
              )}
            </button>
          </nav>
        )}

        {/* Zone 3: Contextual single primary action */}
        <div className="flex items-center gap-2.5 shrink-0">
          {rightSlot}
          {showNewUploadAction && (
            <button
              type="button"
              onClick={onNavigateHome}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2d3f36] bg-[#111714] px-3 py-2 text-xs sm:text-sm font-medium text-[#f3f7f5] hover:border-[#10b981] hover:text-[#34d399] transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>رفع جديد</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}

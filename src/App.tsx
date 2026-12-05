import { useState } from 'react';
import { TopNav, type AppTab } from './components/TopNav';
import { LiveVisionView } from './components/LiveVisionView';
import { AndroidCodeView } from './components/AndroidCodeView';
import { BugAuditView } from './components/BugAuditView';
import { SetupGuideView } from './components/SetupGuideView';
import { downloadAndroidProjectZip } from './data/androidProjectFiles';

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('live');
  const [selectedFileId, setSelectedFileId] = useState<string>('main-activity');
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);

  const handleOpenFixedFile = (fileId: string) => {
    setSelectedFileId(fileId);
    setActiveTab('code');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDownloadZip = () => {
    downloadAndroidProjectZip();
    setDownloadNotice('Downloaded OptiGuide-Android-Refactored.zip');
    window.setTimeout(() => setDownloadNotice(null), 3200);
  };

  return (
    <div className="min-h-screen bg-[#0B0D10] text-[#F3F5F8] flex flex-col">
      <TopNav
        activeTab={activeTab}
        onSelectTab={(tab) => {
          setActiveTab(tab);
          window.scrollTo({ top: 0 });
        }}
        onDownloadZip={handleDownloadZip}
      />

      {downloadNotice && (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-4 top-16 z-50 rounded-lg border border-[#F5C400]/60 bg-[#14171C] px-4 py-2.5 text-xs font-medium text-[#F5C400] shadow-lg"
        >
          {downloadNotice}
        </div>
      )}

      <main className="flex-1">
        {activeTab === 'live' && <LiveVisionView />}
        {activeTab === 'code' && (
          <AndroidCodeView
            selectedFileId={selectedFileId}
            onSelectFile={setSelectedFileId}
          />
        )}
        {activeTab === 'audit' && (
          <BugAuditView onOpenFixedFile={handleOpenFixedFile} />
        )}
        {activeTab === 'setup' && (
          <SetupGuideView onOpenFile={handleOpenFixedFile} />
        )}
      </main>
    </div>
  );
}

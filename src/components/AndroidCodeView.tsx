import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Download, FileCode2, Search } from 'lucide-react';
import {
  ANDROID_PROJECT_FILES,
  FOLDER_ORDER,
  type AndroidProjectFile,
} from '../data/androidProjectFiles';
import { CodeBlock } from './CodeBlock';

interface AndroidCodeViewProps {
  selectedFileId: string;
  onSelectFile: (fileId: string) => void;
}

export function AndroidCodeView({
  selectedFileId,
  onSelectFile,
}: AndroidCodeViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const activeItemRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedFileId]);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return ANDROID_PROJECT_FILES;
    return ANDROID_PROJECT_FILES.filter(
      (f) =>
        f.name.toLowerCase().includes(q) ||
        f.path.toLowerCase().includes(q) ||
        f.summary.toLowerCase().includes(q)
    );
  }, [searchQuery]);

  const groupedFiles = useMemo(() => {
    return FOLDER_ORDER.map((folder) => ({
      folder,
      files: filteredFiles.filter((f) => f.folder === folder),
    })).filter((group) => group.files.length > 0);
  }, [filteredFiles]);

  const activeFile: AndroidProjectFile =
    ANDROID_PROJECT_FILES.find((f) => f.id === selectedFileId) ?? ANDROID_PROJECT_FILES[0];

  const lineCount = activeFile.content.replace(/\n$/, '').split('\n').length;

  const handleCopyFile = async () => {
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopiedId(activeFile.id);
      window.setTimeout(() => setCopiedId((curr) => (curr === activeFile.id ? null : curr)), 2000);
    } catch {
      // Fallback textarea copy
      const el = document.createElement('textarea');
      el.value = activeFile.content;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
      setCopiedId(activeFile.id);
      window.setTimeout(() => setCopiedId((curr) => (curr === activeFile.id ? null : curr)), 2000);
    }
  };

  const handleDownloadSingleFile = () => {
    const blob = new Blob([activeFile.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeFile.name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
  };

  return (
    <div className="mx-auto max-w-[1320px] px-4 sm:px-6 pt-5 pb-24 md:pb-12">
      <div className="mb-5">
        <h1 className="font-display text-2xl sm:text-[28px] font-bold tracking-tight text-[#F3F5F8]">
          Refactored Android Studio Codebase
        </h1>
        <p className="mt-1 text-sm text-[#9BA3B0]">
          {ANDROID_PROJECT_FILES.length} files · Package com.example.blindvision · AGP 8.7.3 · Kotlin 2.0.21 · Java 17
        </p>
      </div>

      {/* Main split file explorer + syntax viewer */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-stretch">
        {/* Sidebar file explorer */}
        <aside
          aria-label="Android project files"
          className="lg:col-span-3 flex flex-col rounded-xl border border-[#262B34] bg-[#14171C] overflow-hidden lg:h-[700px]"
        >
          <div className="border-b border-[#262B34] p-3">
            <label htmlFor="code-file-search" className="sr-only">
              Filter project files
            </label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6E7787]"
                aria-hidden="true"
              />
              <input
                id="code-file-search"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter files..."
                className="w-full rounded-md border border-[#262B34] bg-[#0B0D10] py-1.5 pl-8 pr-3 text-xs text-[#F3F5F8] placeholder:text-[#6E7787] focus:border-[#F5C400]"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-2.5 max-h-[380px] lg:max-h-none">
            {groupedFiles.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-[#9BA3B0]">
                No files match &ldquo;{searchQuery}&rdquo;.
              </div>
            ) : (
              groupedFiles.map((group) => (
                <div key={group.folder}>
                  <div className="px-2.5 py-0.5 text-[11px] font-semibold text-[#6E7787]">
                    {group.folder}
                  </div>
                  <ul className="space-y-0.5">
                    {group.files.map((file) => {
                      const isActive = file.id === activeFile.id;
                      return (
                        <li key={file.id}>
                          <button
                            ref={isActive ? activeItemRef : undefined}
                            type="button"
                            onClick={() => onSelectFile(file.id)}
                            aria-current={isActive ? 'true' : undefined}
                            className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors min-h-[30px] cursor-pointer ${
                              isActive
                                ? 'bg-[#F5C400]/15 text-[#F5C400] font-semibold'
                                : 'text-[#CBD5E1] hover:bg-[#1B1F26] hover:text-white'
                            }`}
                          >
                            <span className="inline-flex items-center gap-2 truncate">
                              <FileCode2 className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
                              <span className="truncate font-mono">{file.name}</span>
                            </span>
                            {file.fixesCount > 0 && (
                              <span className="font-mono text-[10px] text-[#9BA3B0] tabular-nums shrink-0">
                                {file.fixesCount} fix{file.fixesCount === 1 ? '' : 'es'}
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))
            )}
          </div>
        </aside>

        {/* Code viewer pane */}
        <section
          aria-label={`Code viewer for ${activeFile.name}`}
          className="lg:col-span-9 flex flex-col rounded-xl border border-[#262B34] bg-[#14171C] overflow-hidden lg:h-[700px]"
        >
          <div className="flex flex-col gap-3 border-b border-[#262B34] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <h2 className="font-mono font-semibold text-[#F3F5F8] truncate">
                  {activeFile.path}
                </h2>
                <span className="text-xs text-[#6E7787] font-mono tabular-nums whitespace-nowrap">
                  · {lineCount} lines
                </span>
              </div>
              <p className="mt-0.5 text-xs text-[#9BA3B0]">{activeFile.summary}</p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleCopyFile}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#373E4B] bg-[#1B1F26] px-3 py-1.5 text-xs font-medium text-[#F3F5F8] hover:border-[#F5C400] hover:text-[#F5C400] transition-colors whitespace-nowrap min-h-[34px] cursor-pointer"
              >
                {copiedId === activeFile.id ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[#4ADE80]" aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Copy File</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleDownloadSingleFile}
                aria-label={`Download ${activeFile.name}`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#262B34] px-3 py-1.5 text-xs font-medium text-[#9BA3B0] hover:border-[#373E4B] hover:text-[#F3F5F8] transition-colors whitespace-nowrap min-h-[34px] cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Save</span>
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-auto bg-[#0D1015] py-3 max-h-[600px] lg:max-h-none">
            <CodeBlock code={activeFile.content} language={activeFile.language} />
          </div>
        </section>
      </div>
    </div>
  );
}

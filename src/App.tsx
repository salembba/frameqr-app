import { useCallback, useEffect, useMemo, useState } from 'react';
import { Header } from './components/Header.tsx';
import type { MainTab } from './components/Header.tsx';
import { ManageLinksView } from './components/ManageLinksView.tsx';
import { MediaViewerPage } from './components/MediaViewerPage.tsx';
import { ShareResultView } from './components/ShareResultView.tsx';
import { UploadView } from './components/UploadView.tsx';
import { WebsiteQrView } from './components/WebsiteQrView.tsx';
import type { MediaItem, UploadedMediaItem } from './lib/media.ts';
import { decodeQrHash } from './lib/qrVault.ts';

function parseViewerId(pathname: string): string | null {
  const match = /^\/v\/([A-Za-z0-9_-]{8,32})\/?$/.exec(pathname);
  return match ? match[1] : null;
}

function parseSavedQrId(pathname: string): string | null {
  const match = /^\/qr\/([A-Za-z0-9_-]{8,32})\/?$/.exec(pathname);
  return match ? match[1] : null;
}

function isManagePath(pathname: string): boolean {
  return /^\/manage\/?$/.test(pathname);
}

function isWebsiteQrPath(pathname: string): boolean {
  return /^\/website-qr\/?$/.test(pathname);
}

export default function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const [urlHash, setUrlHash] = useState(() => window.location.hash);
  const [sessionUploads, setSessionUploads] = useState<UploadedMediaItem[]>([]);
  const [activeResultId, setActiveResultId] = useState<string | null>(null);
  const [customQrUrl, setCustomQrUrl] = useState<string>('');
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const handleRouteSync = () => {
      setPathname(window.location.pathname);
      setUrlHash(window.location.hash);
    };
    window.addEventListener('popstate', handleRouteSync);
    window.addEventListener('hashchange', handleRouteSync);
    return () => {
      window.removeEventListener('popstate', handleRouteSync);
      window.removeEventListener('hashchange', handleRouteSync);
    };
  }, []);

  const navigate = useCallback((nextPath: string) => {
    if (window.location.pathname !== nextPath || window.location.hash) {
      window.history.pushState(null, '', nextPath);
    }
    setPathname(nextPath);
    setUrlHash('');
  }, []);

  const viewerId = parseViewerId(pathname);
  const decodedHashQr = useMemo(() => decodeQrHash(urlHash), [urlHash]);
  const activeTab: MainTab = isManagePath(pathname)
    ? 'manage'
    : isWebsiteQrPath(pathname) || Boolean(decodedHashQr)
      ? 'website-qr'
      : 'upload';

  const activeResult =
    activeTab === 'upload' && activeResultId
      ? sessionUploads.find((item) => item.id === activeResultId) ?? null
      : null;

  const handleNavigateHome = useCallback(() => {
    setActiveResultId(null);
    navigate('/');
  }, [navigate]);

  const handleSelectTab = useCallback(
    (tab: MainTab) => {
      setNotice(null);
      if (tab === 'manage') {
        navigate('/manage');
      } else if (tab === 'website-qr') {
        setCustomQrUrl('');
        navigate('/website-qr');
      } else {
        setActiveResultId(null);
        navigate('/');
      }
    },
    [navigate]
  );

  const handleCustomizeQr = useCallback(
    (url: string) => {
      setNotice(null);
      setCustomQrUrl(url);
      navigate('/website-qr');
    },
    [navigate]
  );

  const handleOpenViewer = useCallback(
    (id: string) => {
      navigate(`/v/${id}`);
    },
    [navigate]
  );

  const handleUploadSuccess = useCallback(
    (item: UploadedMediaItem) => {
      setNotice(null);
      setSessionUploads((prev) => [item, ...prev.filter((existing) => existing.id !== item.id)]);
      setActiveResultId(item.id);
      if (window.location.pathname !== '/') {
        navigate('/');
      }
    },
    [navigate]
  );

  const handleDeleteWithToken = useCallback(
    async (id: string, deleteToken: string): Promise<string | null> => {
      try {
        const res = await fetch(`/api/media/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${deleteToken}`,
          },
        });
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;

        if (!res.ok && res.status !== 404) {
          return payload?.error || 'تعذّر حذف هذا الملف. حاول مرة أخرى.';
        }

        const removed = sessionUploads.find((u) => u.id === id);
        setSessionUploads((prev) => prev.filter((u) => u.id !== id));
        setActiveResultId((prev) => (prev === id ? null : prev));
        setNotice(
          removed
            ? `تم حذف «${removed.originalName}» نهائياً وإلغاء رمز QR الخاص به.`
            : 'تم حذف الملف نهائياً.'
        );
        return null;
      } catch {
        return 'حدث خطأ في الاتصال أثناء حذف الملف. حاول مجدداً.';
      }
    },
    [sessionUploads]
  );

  const handleDeleteSessionItem = useCallback(
    async (id: string): Promise<string | null> => {
      const target = sessionUploads.find((u) => u.id === id);
      if (!target) return 'مفتاح الحذف غير متوفر لهذا الملف.';
      return handleDeleteWithToken(id, target.deleteToken);
    },
    [handleDeleteWithToken, sessionUploads]
  );

  const handleItemDeletedExternally = useCallback((id: string) => {
    setSessionUploads((prev) => prev.filter((u) => u.id !== id));
    setActiveResultId((prev) => (prev === id ? null : prev));
  }, []);

  const handleItemUpdatedExternally = useCallback((updated: MediaItem) => {
    setSessionUploads((prev) =>
      prev.map((item) =>
        item.id === updated.id
          ? {
              ...item,
              currentViews: updated.currentViews,
              maxViews: updated.maxViews,
              status: updated.status,
              effectiveStatus: updated.effectiveStatus,
              expiresAt: updated.expiresAt,
              expiresIn: updated.expiresIn,
            }
          : item
      )
    );
  }, []);

  if (viewerId) {
    const ownedItem = sessionUploads.find((u) => u.id === viewerId);
    return (
      <MediaViewerPage
        mediaId={viewerId}
        ownerDeleteToken={ownedItem?.deleteToken}
        onNavigateHome={handleNavigateHome}
        onDeleted={handleItemDeletedExternally}
      />
    );
  }

  const savedQrId = parseSavedQrId(pathname);
  if (savedQrId) {
    return (
      <div className="flex min-h-dvh flex-col bg-[#0b0f0d] text-[#f3f7f5]">
        <Header
          onNavigateHome={handleNavigateHome}
          showNav
          activeTab="website-qr"
          onSelectTab={handleSelectTab}
          showNewUploadAction
        />
        <WebsiteQrView key={`saved-${savedQrId}`} savedQrId={savedQrId} />
        <footer className="mt-auto border-t border-[#1f2b25]">
          <div className="mx-auto flex w-full max-w-5xl flex-col gap-1 px-4 py-5 text-xs text-[#76887e] sm:flex-row sm:items-center sm:justify-between sm:px-8">
            <span>FrameQR — مشاركة الوسائط وتوليد أكواد QR</span>
            <span>صور وفيديو حتى 2.5 جيجابايت · أكواد QR مخصصة بصيغة PNG و SVG</span>
          </div>
        </footer>
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col bg-[#0b0f0d] text-[#f3f7f5]">
      <Header
        onNavigateHome={handleNavigateHome}
        showNav
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        showNewUploadAction={
          Boolean(activeResult) || activeTab === 'manage' || activeTab === 'website-qr'
        }
      />

      {activeTab === 'manage' ? (
        <ManageLinksView
          onNavigateUpload={() => handleSelectTab('upload')}
          onOpenViewer={handleOpenViewer}
          onCustomizeQr={handleCustomizeQr}
          onItemDeleted={handleItemDeletedExternally}
          onItemUpdated={handleItemUpdatedExternally}
        />
      ) : activeTab === 'website-qr' ? (
        <WebsiteQrView
          key={decodedHashQr ? `hash-${urlHash}` : customQrUrl || 'default-website-qr'}
          initialUrl={decodedHashQr ? decodedHashQr.targetUrl : customQrUrl}
          initialTitle={decodedHashQr?.title}
          initialStyle={decodedHashQr?.styleConfig}
          restoredFromHash={Boolean(decodedHashQr)}
        />
      ) : activeResult ? (
        <ShareResultView
          item={activeResult}
          onUploadAnother={() => {
            setActiveResultId(null);
            setNotice(null);
          }}
          onOpenViewer={handleOpenViewer}
          onOpenManage={() => handleSelectTab('manage')}
          onCustomizeQr={handleCustomizeQr}
          onDelete={handleDeleteWithToken}
        />
      ) : (
        <UploadView
          onUploadSuccess={handleUploadSuccess}
          sessionUploads={sessionUploads}
          onSelectSessionItem={(item) => {
            setNotice(null);
            setActiveResultId(item.id);
          }}
          onOpenViewer={handleOpenViewer}
          onDeleteSessionItem={handleDeleteSessionItem}
          notice={notice}
          onDismissNotice={() => setNotice(null)}
        />
      )}

      <footer className="mt-auto border-t border-[#1f2b25]">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-1 px-4 py-5 text-xs text-[#76887e] sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <span>FrameQR — مشاركة الوسائط وتوليد أكواد QR</span>
          <span>صور وفيديو حتى 2.5 جيجابايت · أكواد QR مخصصة بصيغة PNG و SVG</span>
        </div>
      </footer>
    </div>
  );
}

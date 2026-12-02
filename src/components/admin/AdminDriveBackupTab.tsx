import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CloudUpload,
  Download,
  ExternalLink,
  FileCode2,
  FolderOpen,
  HardDrive,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { useApp } from '../../contexts/AppContext.tsx';
import {
  clearDriveAccessToken,
  connectGoogleDriveOAuth,
  getDriveAccessToken,
} from '../../lib/firebase.ts';
import type { ProjectExportManifest } from '../../server/lib/projectExporter.ts';
import { apiRequest } from '../../services/apiClient.ts';
import {
  deleteDriveFileById,
  DriveAuthExpiredError,
  inspectFoodvistaDriveFolder,
  saveAllProjectFilesToFoodvistaDrive,
  type DriveFileSummary,
  type SaveToDriveProgress,
  type SaveToDriveResult,
} from '../../services/googleDriveService.ts';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const AdminDriveBackupTab: React.FC = () => {
  const {
    t,
    lang,
    settings,
    categories,
    products,
    tables,
    availability,
    showToast,
  } = useApp();

  const [driveToken, setDriveToken] = useState<string | null>(() => getDriveAccessToken());
  const [connecting, setConnecting] = useState(false);

  const [manifest, setManifest] = useState<ProjectExportManifest | null>(null);
  const [loadingManifest, setLoadingManifest] = useState(false);

  const [existingFolder, setExistingFolder] = useState<DriveFileSummary | null>(null);
  const [driveChildren, setDriveChildren] = useState<DriveFileSummary[]>([]);
  const [loadingDrive, setLoadingDrive] = useState(false);

  const [confirmSaveOpen, setConfirmSaveOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DriveFileSummary | null>(null);

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [progress, setProgress] = useState<SaveToDriveProgress | null>(null);
  const [lastResult, setLastResult] = useState<SaveToDriveResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const needsAuth = !driveToken;

  const loadManifest = useCallback(async () => {
    setLoadingManifest(true);
    setErrorMsg(null);
    try {
      const data = await apiRequest<ProjectExportManifest>('/project-export/files');
      setManifest(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load web project files.');
    } finally {
      setLoadingManifest(false);
    }
  }, []);

  const refreshDriveFolder = useCallback(async (token: string) => {
    setLoadingDrive(true);
    setErrorMsg(null);
    try {
      const info = await inspectFoodvistaDriveFolder(token);
      setExistingFolder(info.folder);
      setDriveChildren(info.children);
    } catch (err) {
      if (err instanceof DriveAuthExpiredError) {
        clearDriveAccessToken();
        setDriveToken(null);
      }
      setErrorMsg(err instanceof Error ? err.message : 'Failed to inspect Google Drive.');
    } finally {
      setLoadingDrive(false);
    }
  }, []);

  useEffect(() => {
    void loadManifest();
  }, [loadManifest]);

  useEffect(() => {
    if (driveToken) {
      void refreshDriveFolder(driveToken);
    } else {
      setExistingFolder(null);
      setDriveChildren([]);
    }
  }, [driveToken, refreshDriveFolder]);

  const handleConnectDrive = async () => {
    setConnecting(true);
    setErrorMsg(null);
    try {
      const { accessToken } = await connectGoogleDriveOAuth();
      setDriveToken(accessToken);
      showToast('Google Drive connected for Foodvista backup.', 'success');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Google Drive sign-in was cancelled or failed.',
      );
    } finally {
      setConnecting(false);
    }
  };

  const handleConfirmSaveToDrive = async () => {
    if (!driveToken || !manifest) return;
    setConfirmSaveOpen(false);
    setSaving(true);
    setErrorMsg(null);
    setLastResult(null);

    try {
      const res = await saveAllProjectFilesToFoodvistaDrive({
        accessToken: driveToken,
        manifest,
        liveDataSnapshot: {
          settings,
          categories,
          products,
          tables,
          availability,
        },
        onProgress: setProgress,
      });
      setLastResult(res);
      showToast(
        `Saved ${manifest.files.length} web files + Foodvista.json to Google Drive ("Foodvista").`,
        'success',
      );
      await refreshDriveFolder(driveToken);
    } catch (err) {
      if (err instanceof DriveAuthExpiredError) {
        clearDriveAccessToken();
        setDriveToken(null);
      }
      const msg = err instanceof Error ? err.message : 'Failed to save files to Google Drive.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDeleteDriveFile = async () => {
    if (!driveToken || !deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setDeleting(true);
    setErrorMsg(null);

    try {
      await deleteDriveFileById(driveToken, target.id);
      showToast(`Deleted "${target.name}" from Google Drive.`, 'info');
      await refreshDriveFolder(driveToken);
    } catch (err) {
      if (err instanceof DriveAuthExpiredError) {
        clearDriveAccessToken();
        setDriveToken(null);
      }
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete Google Drive file.');
    } finally {
      setDeleting(false);
    }
  };

  const handleDownloadLocalBundle = () => {
    if (!manifest) return;
    const bundle = JSON.stringify(
      {
        ...manifest,
        liveRestaurantData: { settings, categories, products, tables, availability },
      },
      null,
      2,
    );
    const blob = new Blob([bundle], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Foodvista.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const progressPct =
    progress && progress.total > 0 ? Math.round((progress.completed / progress.total) * 100) : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#171717]">
            {t.driveBackupTitle}
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-neutral-500">{t.driveBackupSubtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!manifest}
            onClick={handleDownloadLocalBundle}
            className="inline-flex items-center gap-1.5 rounded-xl border border-neutral-200 bg-white px-3.5 py-2 text-xs font-semibold text-[#171717] hover:bg-neutral-50 disabled:opacity-50"
          >
            <Download className="h-4 w-4 text-[#F97316]" />
            Download Foodvista.json
          </button>

          {driveToken && (
            <button
              type="button"
              disabled={loadingDrive}
              onClick={() => void refreshDriveFolder(driveToken)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-neutral-200 bg-white px-3.5 py-2 text-xs font-semibold text-[#171717] hover:bg-neutral-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${loadingDrive ? 'animate-spin' : ''}`} />
              Refresh Drive
            </button>
          )}
        </div>
      </div>

      {/* Project Files Readiness Summary */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-neutral-200 bg-white p-4">
          <p className="text-xs text-neutral-500">Web Project Files Ready</p>
          <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-[#171717]">
            {loadingManifest ? '...' : manifest ? manifest.totalFiles : 0}
          </p>
          <p className="mt-0.5 text-[11px] text-neutral-500">
            {manifest ? formatBytes(manifest.totalBytes) : 'Scanning project...'}
          </p>
        </div>

        <div className="rounded-2xl border border-neutral-200 bg-white p-4">
          <p className="text-xs text-neutral-500">Target Google Drive Folder</p>
          <p className="mt-1 font-display text-2xl font-extrabold text-[#F97316]">Foodvista</p>
          <p className="mt-0.5 text-[11px] text-neutral-500">
            {needsAuth
              ? 'Authorize Google Drive to inspect'
              : existingFolder
                ? `Existing folder found (${driveChildren.length} top-level entries)`
                : 'Will create new "Foodvista" folder'}
          </p>
        </div>

        <div className="rounded-2xl border border-neutral-200 bg-white p-4">
          <p className="text-xs text-neutral-500">Google Drive Session</p>
          <p
            className={`mt-1 font-display text-xl font-extrabold ${
              driveToken ? 'text-[#16A34A]' : 'text-neutral-500'
            }`}
          >
            {driveToken ? 'Connected' : 'Authorization Required'}
          </p>
          <p className="mt-0.5 text-[11px] text-neutral-500">
            In-memory OAuth session only
          </p>
        </div>
      </div>

      {errorMsg && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-red-200 bg-red-50 p-4 text-xs font-medium text-[#DC2626]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Drive Connection or Save Action Card */}
      <div className="rounded-2xl border border-neutral-200 bg-white p-6">
        {needsAuth ? (
          <div className="flex flex-col items-start justify-between gap-5 sm:flex-row sm:items-center">
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-2 text-sm font-bold text-[#171717]">
                <HardDrive className="h-4 w-4 text-[#F97316]" />
                <span>{t.driveConnectPrompt}</span>
              </div>
              <p className="text-xs text-neutral-500">
                {lang === 'bn'
                  ? 'নিরাপদ Google Drive অ্যাক্সেসের জন্য নিচের বাটনে ক্লিক করে গুগল দিয়ে সাইন ইন করুন।'
                  : 'Sign in with Google to grant Drive permission so FoodVista can create the "Foodvista" folder and upload all web files.'}
              </p>
            </div>

            <button
              type="button"
              disabled={connecting}
              onClick={() => void handleConnectDrive()}
              className="gsi-material-button inline-flex min-h-[44px] items-center gap-3 rounded-full border border-[#747775] bg-white px-5 py-2.5 text-sm font-medium text-[#1F1F1F] shadow-xs transition-colors hover:bg-neutral-50 disabled:opacity-60 shrink-0"
            >
              <div className="gsi-material-button-icon h-5 w-5 shrink-0">
                <svg
                  version="1.1"
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 48 48"
                  className="block h-5 w-5"
                >
                  <path
                    fill="#EA4335"
                    d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                  />
                  <path
                    fill="#34A853"
                    d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                  />
                  <path fill="none" d="M0 0h48v48H0z" />
                </svg>
              </div>
              <span className="gsi-material-button-contents">
                {connecting ? 'Connecting...' : 'Sign in with Google'}
              </span>
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-bold text-[#171717]">
                  Ready to Save All Files into Google Drive (&ldquo;Foodvista&rdquo;)
                </h2>
                <p className="text-xs text-neutral-500">
                  Uploads all {manifest?.totalFiles || 0} project files with folder hierarchy plus
                  one consolidated <span className="font-mono font-semibold">Foodvista.json</span>{' '}
                  backup file.
                </p>
              </div>

              <button
                type="button"
                disabled={saving || !manifest}
                onClick={() => setConfirmSaveOpen(true)}
                className="inline-flex min-h-[46px] items-center gap-2 rounded-xl bg-[#F97316] px-6 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-[#EA580C] disabled:opacity-60"
              >
                <CloudUpload className="h-4 w-4" />
                {saving ? `Uploading (${progressPct}%)...` : t.driveSaveBtn}
              </button>
            </div>

            {saving && progress && (
              <div className="space-y-2 rounded-xl border border-orange-200 bg-orange-50/70 p-4">
                <div className="flex items-center justify-between text-xs font-semibold text-[#171717]">
                  <span className="truncate font-mono">Uploading: {progress.currentItem}</span>
                  <span className="tabular-nums text-[#F97316]">
                    {progress.completed} / {progress.total} ({progressPct}%)
                  </span>
                </div>
                <progress
                  value={progress.completed}
                  max={progress.total}
                  className="h-2.5 w-full overflow-hidden rounded-full accent-[#F97316]"
                />
              </div>
            )}

            {lastResult && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-green-200 bg-green-50 p-4 text-xs">
                <div className="flex items-center gap-2 text-[#16A34A] font-semibold">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>
                    Saved to Google Drive folder <strong>Foodvista</strong> ({lastResult.uploadedCount}{' '}
                    created, {lastResult.updatedCount} updated).
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {lastResult.folder.webViewLink && (
                    <a
                      href={lastResult.folder.webViewLink}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-bold text-[#171717] hover:text-[#F97316]"
                    >
                      Open &ldquo;Foodvista&rdquo; Folder
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                  {lastResult.bundleFile.webViewLink && (
                    <a
                      href={lastResult.bundleFile.webViewLink}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-bold text-[#F97316] hover:underline"
                    >
                      Open Foodvista.json
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Existing Google Drive "Foodvista" Contents + Source Preview */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Drive Folder Contents */}
        <div className="rounded-2xl border border-neutral-200 bg-white p-5">
          <div className="flex items-center justify-between border-b border-neutral-100 pb-3">
            <h3 className="flex items-center gap-2 font-display text-base font-bold text-[#171717]">
              <FolderOpen className="h-4 w-4 text-[#F97316]" />
              Google Drive: &ldquo;Foodvista&rdquo; Contents
            </h3>
            {existingFolder?.webViewLink && (
              <a
                href={existingFolder.webViewLink}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#F97316] hover:underline"
              >
                Open in Drive <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>

          {!driveToken ? (
            <p className="mt-4 text-xs text-neutral-500">
              Connect Google Drive above to view saved files inside &ldquo;Foodvista&rdquo;.
            </p>
          ) : driveChildren.length === 0 ? (
            <p className="mt-4 text-xs text-neutral-500">
              No files in &ldquo;Foodvista&rdquo; yet. Click &ldquo;{t.driveSaveBtn}&rdquo; to create
              your backup.
            </p>
          ) : (
            <div className="mt-3 max-h-80 divide-y divide-neutral-100 overflow-y-auto text-xs">
              {driveChildren.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-[#171717]">{item.name}</p>
                    <p className="text-[11px] text-neutral-500">
                      {item.mimeType === 'application/vnd.google-apps.folder'
                        ? 'Folder'
                        : item.size
                          ? formatBytes(Number(item.size))
                          : 'File'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {item.webViewLink && (
                      <a
                        href={item.webViewLink}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-lg border border-neutral-200 px-2.5 py-1 text-[11px] font-semibold text-neutral-700 hover:bg-neutral-50"
                      >
                        View
                      </a>
                    )}
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => setDeleteTarget(item)}
                      className="rounded-lg border border-red-200 px-2 py-1 text-[#DC2626] hover:bg-red-50 disabled:opacity-50"
                      title={`Delete ${item.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Project File Manifest Preview */}
        <div className="rounded-2xl border border-neutral-200 bg-white p-5">
          <div className="flex items-center justify-between border-b border-neutral-100 pb-3">
            <h3 className="flex items-center gap-2 font-display text-base font-bold text-[#171717]">
              <FileCode2 className="h-4 w-4 text-[#F97316]" />
              Files Included in Backup ({manifest?.totalFiles || 0})
            </h3>
          </div>
          <div className="mt-3 max-h-80 divide-y divide-neutral-100 overflow-y-auto text-xs">
            {(manifest?.files || []).map((f) => (
              <div key={f.path} className="flex items-center justify-between gap-2 py-2">
                <span className="truncate font-mono text-[11px] text-[#171717]">{f.path}</span>
                <span className="shrink-0 tabular-nums text-[11px] text-neutral-500">
                  {formatBytes(f.sizeBytes)}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Explicit Confirmation Modal Before Saving / Updating Files on Google Drive */}
      {confirmSaveOpen && manifest && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setConfirmSaveOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-orange-50 text-[#F97316]">
                  <CloudUpload className="h-5 w-5" />
                </div>
                <h3 className="font-display text-lg font-bold text-[#171717]">
                  Confirm Google Drive Upload
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setConfirmSaveOpen(false)}
                className="rounded-lg p-1 text-neutral-400 hover:bg-neutral-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-2 text-xs leading-relaxed text-neutral-600">
              <p>
                {existingFolder ? (
                  <>
                    Update the existing <strong>&ldquo;Foodvista&rdquo;</strong> folder in your
                    Google Drive with <strong>{manifest.totalFiles} web project files</strong> and{' '}
                    <strong>Foodvista.json</strong>? Matching existing files will be overwritten
                    with the latest code and catalog data.
                  </>
                ) : (
                  <>
                    Create a new <strong>&ldquo;Foodvista&rdquo;</strong> folder in your Google
                    Drive and upload all <strong>{manifest.totalFiles} web project files</strong>{' '}
                    ({formatBytes(manifest.totalBytes)}) plus <strong>Foodvista.json</strong>?
                  </>
                )}
              </p>
            </div>

            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmSaveOpen(false)}
                className="rounded-xl border border-neutral-200 px-4 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmSaveToDrive()}
                className="rounded-xl bg-[#F97316] px-5 py-2 text-xs font-bold text-white hover:bg-[#EA580C]"
              >
                Confirm & Save to Drive
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Confirmation Modal Before Deleting Any Google Drive File */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setDeleteTarget(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-50 text-[#DC2626]">
                <ShieldAlert className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-display text-lg font-bold text-[#171717]">
                  Delete from Google Drive?
                </h3>
                <p className="mt-2 text-xs leading-relaxed text-neutral-600">
                  Are you sure you want to delete <strong>{deleteTarget.name}</strong> from your
                  Google Drive <strong>Foodvista</strong> folder? This action cannot be undone.
                </p>
              </div>
            </div>

            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded-xl border border-neutral-200 px-4 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeleteDriveFile()}
                className="rounded-xl bg-[#DC2626] px-5 py-2 text-xs font-bold text-white hover:bg-red-700"
              >
                Confirm Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

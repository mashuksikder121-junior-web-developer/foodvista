import type { ProjectExportManifest } from '../server/lib/projectExporter.ts';

export interface DriveFileSummary {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  parents?: string[];
}

export interface SaveToDriveProgress {
  phase: 'preparing' | 'folder' | 'files' | 'bundle' | 'done';
  completed: number;
  total: number;
  currentItem: string;
}

export interface SaveToDriveResult {
  folder: DriveFileSummary;
  bundleFile: DriveFileSummary;
  uploadedCount: number;
  updatedCount: number;
}

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export class DriveAuthExpiredError extends Error {
  constructor(message = 'Google Drive session expired. Please sign in with Google again.') {
    super(message);
    this.name = 'DriveAuthExpiredError';
  }
}

async function driveFetch<T>(
  url: string,
  accessToken: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init.headers || {}),
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (res.status === 401) {
    throw new DriveAuthExpiredError();
  }

  if (res.status === 204) {
    return {} as T;
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const apiMessage =
      (data as { error?: { message?: string } })?.error?.message ||
      `Google Drive API request failed (${res.status})`;
    throw new Error(apiMessage);
  }
  return data as T;
}

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export async function findDriveFolder(
  accessToken: string,
  name: string,
  parentId?: string,
): Promise<DriveFileSummary | null> {
  const parts = [
    `name = '${escapeDriveQueryValue(name)}'`,
    `mimeType = '${FOLDER_MIME}'`,
    'trashed = false',
  ];
  if (parentId) {
    parts.push(`'${escapeDriveQueryValue(parentId)}' in parents`);
  } else {
    parts.push(`'root' in parents`);
  }

  const q = encodeURIComponent(parts.join(' and '));
  const data = await driveFetch<{ files?: DriveFileSummary[] }>(
    `${DRIVE_API}/files?q=${q}&fields=files(id,name,mimeType,webViewLink,modifiedTime)&pageSize=5`,
    accessToken,
  );
  return data.files?.[0] || null;
}

async function createDriveFolder(
  accessToken: string,
  name: string,
  parentId?: string,
): Promise<DriveFileSummary> {
  return driveFetch<DriveFileSummary>(
    `${DRIVE_API}/files?fields=id,name,mimeType,webViewLink,modifiedTime`,
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        mimeType: FOLDER_MIME,
        parents: parentId ? [parentId] : ['root'],
      }),
    },
  );
}

async function findChildFileByName(
  accessToken: string,
  parentId: string,
  name: string,
): Promise<DriveFileSummary | null> {
  const q = encodeURIComponent(
    `name = '${escapeDriveQueryValue(name)}' and '${escapeDriveQueryValue(parentId)}' in parents and trashed = false`,
  );
  const data = await driveFetch<{ files?: DriveFileSummary[] }>(
    `${DRIVE_API}/files?q=${q}&fields=files(id,name,mimeType,size,webViewLink,modifiedTime)&pageSize=5`,
    accessToken,
  );
  return data.files?.[0] || null;
}

function buildMultipartBody(params: {
  boundary: string;
  metadata: Record<string, unknown>;
  mimeType: string;
  contentBytes: Uint8Array;
}): Blob {
  const encoder = new TextEncoder();
  const preamble = encoder.encode(
    `--${params.boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(
      params.metadata,
    )}\r\n--${params.boundary}\r\nContent-Type: ${params.mimeType}\r\n\r\n`,
  );
  const closing = encoder.encode(`\r\n--${params.boundary}--`);
  const combined = new Uint8Array(preamble.length + params.contentBytes.length + closing.length);
  combined.set(preamble, 0);
  combined.set(params.contentBytes, preamble.length);
  combined.set(closing, preamble.length + params.contentBytes.length);
  return new Blob([combined], { type: `multipart/related; boundary=${params.boundary}` });
}

function base64ToUint8Array(base64: string): Uint8Array {
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function upsertDriveFile(params: {
  accessToken: string;
  parentId: string;
  name: string;
  mimeType: string;
  contentBytes: Uint8Array;
}): Promise<{ file: DriveFileSummary; updated: boolean }> {
  const existing = await findChildFileByName(params.accessToken, params.parentId, params.name);
  const boundary = `foodvista_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const metadata = existing
    ? { name: params.name, mimeType: params.mimeType }
    : { name: params.name, mimeType: params.mimeType, parents: [params.parentId] };

  const body = buildMultipartBody({
    boundary,
    metadata,
    mimeType: params.mimeType,
    contentBytes: params.contentBytes,
  });

  const url = existing
    ? `${DRIVE_UPLOAD_API}/files/${existing.id}?uploadType=multipart&fields=id,name,mimeType,size,webViewLink,modifiedTime`
    : `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,name,mimeType,size,webViewLink,modifiedTime`;

  const file = await driveFetch<DriveFileSummary>(url, params.accessToken, {
    method: existing ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });

  return { file, updated: Boolean(existing) };
}

export async function inspectFoodvistaDriveFolder(accessToken: string): Promise<{
  folder: DriveFileSummary | null;
  children: DriveFileSummary[];
}> {
  const folder = await findDriveFolder(accessToken, 'Foodvista');
  if (!folder) {
    return { folder: null, children: [] };
  }
  const q = encodeURIComponent(`'${escapeDriveQueryValue(folder.id)}' in parents and trashed = false`);
  const data = await driveFetch<{ files?: DriveFileSummary[] }>(
    `${DRIVE_API}/files?q=${q}&orderBy=folder,name&fields=files(id,name,mimeType,size,webViewLink,modifiedTime)&pageSize=100`,
    accessToken,
  );
  return { folder, children: data.files || [] };
}

export async function deleteDriveFileById(accessToken: string, fileId: string): Promise<void> {
  await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`, accessToken, {
    method: 'DELETE',
  });
}

export async function saveAllProjectFilesToFoodvistaDrive(params: {
  accessToken: string;
  manifest: ProjectExportManifest;
  liveDataSnapshot: Record<string, unknown>;
  onProgress?: (progress: SaveToDriveProgress) => void;
}): Promise<SaveToDriveResult> {
  const { accessToken, manifest, liveDataSnapshot, onProgress } = params;
  const totalSteps = manifest.files.length + 2;

  onProgress?.({
    phase: 'folder',
    completed: 0,
    total: totalSteps,
    currentItem: 'Foodvista/',
  });

  let rootFolder = await findDriveFolder(accessToken, 'Foodvista');
  if (!rootFolder) {
    rootFolder = await createDriveFolder(accessToken, 'Foodvista');
  }

  const folderCache = new Map<string, string>();
  folderCache.set('', rootFolder.id);

  const ensureFolderPath = async (dirPath: string): Promise<string> => {
    if (!dirPath || dirPath === '.') return rootFolder!.id;
    const cached = folderCache.get(dirPath);
    if (cached) return cached;

    const segments = dirPath.split('/').filter(Boolean);
    let currentPath = '';
    let parentId = rootFolder!.id;

    for (const seg of segments) {
      currentPath = currentPath ? `${currentPath}/${seg}` : seg;
      const existingCached = folderCache.get(currentPath);
      if (existingCached) {
        parentId = existingCached;
        continue;
      }
      let folder = await findDriveFolder(accessToken, seg, parentId);
      if (!folder) {
        folder = await createDriveFolder(accessToken, seg, parentId);
      }
      folderCache.set(currentPath, folder.id);
      parentId = folder.id;
    }
    return parentId;
  };

  let uploadedCount = 0;
  let updatedCount = 0;
  const encoder = new TextEncoder();

  for (let i = 0; i < manifest.files.length; i++) {
    const file = manifest.files[i];
    onProgress?.({
      phase: 'files',
      completed: i + 1,
      total: totalSteps,
      currentItem: file.path,
    });

    const lastSlash = file.path.lastIndexOf('/');
    const dirPart = lastSlash >= 0 ? file.path.slice(0, lastSlash) : '';
    const fileName = lastSlash >= 0 ? file.path.slice(lastSlash + 1) : file.path;

    const parentId = await ensureFolderPath(dirPart);
    const bytes =
      file.encoding === 'base64' ? base64ToUint8Array(file.content) : encoder.encode(file.content);

    const { updated } = await upsertDriveFile({
      accessToken,
      parentId,
      name: fileName,
      mimeType: file.mimeType || 'text/plain',
      contentBytes: bytes,
    });

    if (updated) {
      updatedCount += 1;
    } else {
      uploadedCount += 1;
    }
  }

  // Also save one consolidated "Foodvista.json" archive file inside Foodvista folder
  onProgress?.({
    phase: 'bundle',
    completed: manifest.files.length + 1,
    total: totalSteps,
    currentItem: 'Foodvista.json',
  });

  const bundlePayload = JSON.stringify(
    {
      ...manifest,
      liveRestaurantData: liveDataSnapshot,
    },
    null,
    2,
  );

  const bundleRes = await upsertDriveFile({
    accessToken,
    parentId: rootFolder.id,
    name: 'Foodvista.json',
    mimeType: 'application/json',
    contentBytes: encoder.encode(bundlePayload),
  });

  if (bundleRes.updated) {
    updatedCount += 1;
  } else {
    uploadedCount += 1;
  }

  onProgress?.({
    phase: 'done',
    completed: totalSteps,
    total: totalSteps,
    currentItem: 'Foodvista',
  });

  return {
    folder: rootFolder,
    bundleFile: bundleRes.file,
    uploadedCount,
    updatedCount,
  };
}

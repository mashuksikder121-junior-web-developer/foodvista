import fs from 'node:fs/promises';
import path from 'node:path';

export interface ExportedProjectFile {
  path: string;
  mimeType: string;
  encoding: 'utf8' | 'base64';
  content: string;
  sizeBytes: number;
}

export interface ProjectExportManifest {
  projectName: string;
  exportedAt: string;
  totalFiles: number;
  totalBytes: number;
  files: ExportedProjectFile[];
}

const EXCLUDED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  'data',
  '.aistudio',
  '.next',
]);

const EXCLUDED_RELATIVE_PREFIXES = ['public/uploads'];

const BINARY_EXT_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
};

const TEXT_EXT_MIME: Record<string, string> = {
  '.ts': 'text/plain',
  '.tsx': 'text/plain',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.json': 'application/json',
  '.html': 'text/html',
  '.css': 'text/css',
  '.md': 'text/markdown',
  '.rules': 'text/plain',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
  '.yml': 'text/yaml',
  '.yaml': 'text/yaml',
};

const MAX_FILE_BYTES = 2 * 1024 * 1024; // 2 MB safety cap per source file

function isExcludedFile(name: string, relPath: string): boolean {
  if (name === '.DS_Store') return true;
  if (name.startsWith('.env') && name !== '.env.example') return true;
  if (name.endsWith('.log')) return true;
  for (const prefix of EXCLUDED_RELATIVE_PREFIXES) {
    if (relPath === prefix || relPath.startsWith(`${prefix}/`)) return true;
  }
  return false;
}

export async function collectProjectFiles(
  rootDir: string = process.cwd(),
): Promise<ProjectExportManifest> {
  const files: ExportedProjectFile[] = [];

  async function walk(currentDir: string) {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPath = path.relative(rootDir, fullPath).split(path.sep).join('/');

      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        if (EXCLUDED_RELATIVE_PREFIXES.includes(relPath)) continue;
        await walk(fullPath);
        continue;
      }

      if (!entry.isFile() || isExcludedFile(entry.name, relPath)) continue;

      const stat = await fs.stat(fullPath);
      if (stat.size > MAX_FILE_BYTES) continue;

      const ext = path.extname(entry.name).toLowerCase();
      const binaryMime = BINARY_EXT_MIME[ext];
      if (binaryMime) {
        const buf = await fs.readFile(fullPath);
        files.push({
          path: relPath,
          mimeType: binaryMime,
          encoding: 'base64',
          content: buf.toString('base64'),
          sizeBytes: buf.length,
        });
      } else {
        const buf = await fs.readFile(fullPath);
        files.push({
          path: relPath,
          mimeType: TEXT_EXT_MIME[ext] || 'text/plain',
          encoding: 'utf8',
          content: buf.toString('utf8'),
          sizeBytes: buf.length,
        });
      }
    }
  }

  await walk(rootDir);

  const totalBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0);

  return {
    projectName: 'Foodvista',
    exportedAt: new Date().toISOString(),
    totalFiles: files.length,
    totalBytes,
    files,
  };
}

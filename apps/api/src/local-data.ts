import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Resolve the same directory whether the API starts in the workspace or in apps/api.
function defaultDataRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 4; i++) {
    const pkgPath = join(dir, 'package.json');
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { workspaces?: unknown };
        if (pkg.workspaces) return join(dir, '.local-data');
      } catch {
        // Continue looking for the workspace root.
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return join(process.cwd(), '.local-data');
}

let defaultRoot: string | undefined;

export function getDataRoot(): string {
  return process.env.LOCALAPPDATA || (defaultRoot ??= defaultDataRoot());
}

export function writeLocalJson(filePath: string, value: object, { compact = false } = {}): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporaryPath, JSON.stringify(value, null, compact ? 0 : 2), { encoding: 'utf-8', mode: 0o600, flag: 'wx' });
    renameSync(temporaryPath, filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') rmSync(temporaryPath, { force: true });
    throw err;
  }
}

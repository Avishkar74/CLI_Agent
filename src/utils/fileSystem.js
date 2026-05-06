import fs from 'fs-extra';
import path from 'path';
import crypto from 'crypto';

export function safeResolveOutputPath(baseDir, relativePath) {
  const resolved = path.resolve(baseDir, relativePath);
  const normalizedBase = path.resolve(baseDir);
  if (!resolved.startsWith(normalizedBase + path.sep) && resolved !== normalizedBase) {
    throw new Error(`Path traversal detected: ${relativePath}`);
  }
  return resolved;
}

export async function atomicWriteFile(filePath, content, encoding = 'utf8') {
  const dir = path.dirname(filePath);
  await fs.ensureDir(dir);
  const tempName = `.tmp_${path.basename(filePath)}_${crypto.randomBytes(6).toString('hex')}`;
  const tempPath = path.join(dir, tempName);
  await fs.writeFile(tempPath, content, encoding);
  await fs.move(tempPath, filePath, { overwrite: true });
}
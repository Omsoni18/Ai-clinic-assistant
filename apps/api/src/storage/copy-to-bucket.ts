/**
 * Copies the files in STORAGE_DIR to the STORAGE_S3_* bucket and checks each one (docs/SCALING.md):
 *   pnpm --filter @clinic/api storage:copy
 * Run it on the server that has the files, before its disk is removed. Files are copied as they
 * are, still encrypted. Ones already in the bucket are left alone, so it can be run again.
 */
import { readdir, readFile } from 'fs/promises';
import { join, relative, resolve } from 'path';
import { env } from '../config/env';
import { bucketFromEnv, type S3Bucket } from './s3';

export async function copyToBucket(dir: string, bucket: S3Bucket) {
  const root = resolve(dir);
  let copied = 0;
  let there = 0;
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  for (const e of entries) {
    if (!e.isFile() || e.name.endsWith('.tmp')) continue;
    const path = join(e.parentPath, e.name);
    const key = relative(root, path).split('\\').join('/');
    if (await bucket.get(key)) {
      there++;
      continue;
    }
    const data = await readFile(path);
    await bucket.put(key, data);
    if (!(await bucket.get(key))?.equals(data)) throw new Error(`${key} did not arrive in the bucket unchanged`);
    copied++;
  }
  return { copied, there };
}

if (require.main === module) {
  const bucket = bucketFromEnv();
  if (!bucket) throw new Error('Set the STORAGE_S3_* settings first');
  copyToBucket(env.storageDir, bucket)
    .then((r) => console.log(`Copied and checked ${r.copied} files; ${r.there} were already in the bucket.`))
    .catch((e: Error) => { console.error(e.message); process.exitCode = 1; });
}

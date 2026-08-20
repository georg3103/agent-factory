import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const makeRunId = (id: number | string, now = new Date()): string => {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

  return `${stamp}-${id}`;
};

export const writeArtifact = async (
  runsDir: string,
  fileName: string,
  content: string
): Promise<string> => {
  const filePath = join(runsDir, fileName);

  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content, 'utf-8');

  return filePath;
};

export const writeJsonArtifact = (
  runsDir: string,
  fileName: string,
  data: unknown
): Promise<string> => writeArtifact(runsDir, fileName, JSON.stringify(data, null, 2));

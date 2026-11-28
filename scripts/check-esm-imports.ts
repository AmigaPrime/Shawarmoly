import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const TARGET_DIRS = ['shared', 'server', 'api'] as const;

interface ImportViolation {
  file: string;
  line: number;
  specifier: string;
}

function stripCommentsPreserveLines(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) => match.replace(/[^\n]/g, ' '));
}

function getLineNumber(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (source.charCodeAt(i) === 10) {
      line += 1;
    }
  }
  return line;
}

async function collectTsFiles(dirPath: string): Promise<string[]> {
  const entries = await readdir(dirPath, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectTsFiles(fullPath)));
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      files.push(fullPath);
    }
  }

  return files;
}

function checkFileSource(filePath: string, source: string): ImportViolation[] {
  const sanitized = stripCommentsPreserveLines(source);
  const violations: ImportViolation[] = [];
  const patterns: RegExp[] = [
    /\bfrom\s+(['"])(\.\.?\/[^'"]+)\1/g,
    /(?:^|[;\n])\s*import\s+(['"])(\.\.?\/[^'"]+)\1/g,
    /\bimport\s*\(\s*(['"])(\.\.?\/[^'"]+)\1\s*\)/g,
  ];

  const seenOffsets = new Set<number>();

  for (const pattern of patterns) {
    for (const match of sanitized.matchAll(pattern)) {
      const specifier = match[2];
      if (!specifier || specifier.endsWith('.js')) {
        continue;
      }

      const matchStart = match.index ?? 0;
      const specOffset = matchStart + match[0].lastIndexOf(specifier);
      if (seenOffsets.has(specOffset)) {
        continue;
      }
      seenOffsets.add(specOffset);

      violations.push({
        file: filePath,
        line: getLineNumber(sanitized, specOffset),
        specifier,
      });
    }
  }

  return violations;
}

async function main(): Promise<void> {
  const rootDir = process.cwd();
  const allFiles: string[] = [];

  for (const dir of TARGET_DIRS) {
    const targetPath = path.join(rootDir, dir);
    allFiles.push(...(await collectTsFiles(targetPath)));
  }

  allFiles.sort();

  const violations: ImportViolation[] = [];
  for (const absPath of allFiles) {
    const relPath = path.relative(rootDir, absPath);
    const content = await readFile(absPath, 'utf8');
    violations.push(...checkFileSource(relPath, content));
  }

  if (violations.length > 0) {
    violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
    console.error('Relative ESM imports in shared/, server/, and api/ must end with ".js":');
    for (const v of violations) {
      console.error(`  ${v.file}:${v.line} -> ${v.specifier}`);
    }
    process.exit(1);
  }

  console.log(
    `ESM import check passed (${allFiles.length} files scanned across ${TARGET_DIRS.join(', ')}).`,
  );
}

await main();

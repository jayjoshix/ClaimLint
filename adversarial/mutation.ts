import { spawn } from 'node:child_process';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { z } from 'zod';
import { lexical } from '../src/canonical.js';
import type { DetectionLayer, ProbeOutput } from './probe.js';

const SAFE_MUTANT_ID = /^[A-Z0-9][A-Z0-9_-]*$/;

const PatchSchema = z.strictObject({
  file: z
    .string()
    .regex(/^src\/[A-Za-z0-9_-]+\.ts$/, 'Patch target must live under src/'),
  target: z.string().min(1),
  replacement: z.string().min(1),
});

const MutantSpecSchema = z.strictObject({
  id: z.string().regex(SAFE_MUTANT_ID),
  category: z.string().min(1),
  description: z.string().min(1),
  rationale: z.string().min(1),
  targetRule: z.string().min(1),
  expectedStatus: z.enum(['KILLED', 'SURVIVED']),
  expectedLayers: z.array(
    z.enum(['conformance', 'regression', 'property', 'oracle', 'stateful']),
  ),
  patches: z.array(PatchSchema).min(1),
});

export const MutationManifestSchema = z.strictObject({
  catalogueVersion: z.literal('1.0'),
  schemaVersion: z.literal('1.0'),
  mutants: z.array(MutantSpecSchema).min(1),
});

export type MutantSpec = z.infer<typeof MutantSpecSchema>;
export type MutationManifest = z.infer<typeof MutationManifestSchema>;

export type MutantStatus = 'KILLED' | 'SURVIVED' | 'ERROR';

export interface MutantResult {
  id: string;
  category: string;
  description: string;
  rationale: string;
  targetRule: string;
  expectedStatus: 'KILLED' | 'SURVIVED';
  status: MutantStatus;
  killedBy: DetectionLayer[];
  layerOutcomes?: Record<DetectionLayer, { killed: boolean; reason?: string }>;
  error?: string;
  durationMs: number;
}

export interface MutationReport {
  catalogueVersion: string;
  total: number;
  killed: number;
  survived: number;
  errored: number;
  semanticMutationScore: number;
  multiLayerKills: string[];
  singleLayerKills: { id: string; layer: DetectionLayer }[];
  durationMs: number;
  results: MutantResult[];
}

export class MutationHarnessError extends Error {}

export function defaultManifestPath(): string {
  return fileURLToPath(
    new URL('../mutation/v1/manifest.json', import.meta.url),
  );
}

function repoRoot(): string {
  return fileURLToPath(new URL('..', import.meta.url));
}

interface BaselineCompiler {
  rootNames: string[];
  service: ts.LanguageService;
  overrides: Map<string, { content: string; version: number }>;
  dependents: Map<string, Set<string>>;
  root: string;
}

function normalizeFsPath(p: string): string {
  return resolvePath(p).replaceAll('\\', '/');
}

function buildReverseDependencyGraph(
  root: string,
  fileNames: readonly string[],
): Map<string, Set<string>> {
  const directImporters = new Map<string, Set<string>>();
  for (const file of fileNames) {
    const norm = normalizeFsPath(file);
    directImporters.set(norm, new Set());
  }
  for (const file of fileNames) {
    const norm = normalizeFsPath(file);
    const content = ts.sys.readFile(file) ?? '';
    const info = ts.preProcessFile(content, true, true);
    for (const imp of info.importedFiles) {
      if (!imp.fileName.startsWith('.')) continue;
      const resolved = normalizeFsPath(
        resolvePath(dirname(file), imp.fileName.replace(/\.js$/, '.ts')),
      );
      directImporters.get(resolved)?.add(norm);
    }
  }
  // Compute transitive closure of dependents per file (plus self)
  const closure = new Map<string, Set<string>>();
  for (const file of fileNames) {
    const start = normalizeFsPath(file);
    const seen = new Set<string>([start]);
    const queue = [start];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const next of directImporters.get(cur) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    closure.set(start, seen);
  }
  void root;
  return closure;
}

function createBaselineCompiler(root: string): BaselineCompiler {
  const configPath = join(root, 'tsconfig.json');
  const readConfig = ts.readConfigFile(configPath, ts.sys.readFile);
  if (readConfig.error) {
    throw new MutationHarnessError(
      ts.flattenDiagnosticMessageText(readConfig.error.messageText, '\n'),
    );
  }
  const parsed = ts.parseJsonConfigFileContent(readConfig.config, ts.sys, root);
  const options: ts.CompilerOptions = { ...parsed.options, noEmit: true };
  const overrides = new Map<string, { content: string; version: number }>();

  const lsHost: ts.LanguageServiceHost = {
    getScriptFileNames: () => parsed.fileNames,
    getScriptVersion: (fileName) => {
      const entry = overrides.get(normalizeFsPath(fileName));
      return entry ? `m-${entry.version}` : 'base-0';
    },
    getScriptSnapshot: (fileName) => {
      const entry = overrides.get(normalizeFsPath(fileName));
      if (entry) return ts.ScriptSnapshot.fromString(entry.content);
      const text = ts.sys.readFile(fileName);
      return text === undefined
        ? undefined
        : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => root,
    getCompilationSettings: () => options,
    getDefaultLibFileName: (opts) => ts.getDefaultLibFilePath(opts),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  };
  const service = ts.createLanguageService(lsHost, ts.createDocumentRegistry());
  // Warm up baseline program once on all files
  for (const file of parsed.fileNames) {
    service.getSyntacticDiagnostics(file);
    service.getSemanticDiagnostics(file);
  }
  const dependents = buildReverseDependencyGraph(root, parsed.fileNames);
  return {
    rootNames: parsed.fileNames,
    service,
    overrides,
    dependents,
    root,
  };
}

let nextOverrideVersion = 1;

function compileCheckMutant(
  compiler: BaselineCompiler,
  mutatedFiles: Map<string, string>,
): string | undefined {
  const affectedFiles = new Set<string>();
  const activeKeys: string[] = [];
  for (const [relPath, content] of mutatedFiles) {
    const abs = normalizeFsPath(resolvePath(compiler.root, relPath));
    activeKeys.push(abs);
    compiler.overrides.set(abs, { content, version: nextOverrideVersion++ });
    affectedFiles.add(abs);
    // Also verify core runtime modules that import mutated files
    for (const dep of compiler.dependents.get(abs) ?? []) {
      if (
        dep.endsWith('/resolver.ts') ||
        dep.endsWith('/validation.ts') ||
        dep.endsWith('/evidence.ts')
      ) {
        affectedFiles.add(dep);
      }
    }
  }
  try {
    const errors: ts.Diagnostic[] = [];
    for (const file of affectedFiles) {
      for (const diag of [
        ...compiler.service.getSyntacticDiagnostics(file),
        ...compiler.service.getSemanticDiagnostics(file),
      ]) {
        if (diag.category === ts.DiagnosticCategory.Error) errors.push(diag);
      }
      if (errors.length >= 5) break;
    }
    if (errors.length === 0) return undefined;
    return errors
      .slice(0, 5)
      .map((d) => {
        const msg = ts.flattenDiagnosticMessageText(d.messageText, ' ');
        const file = d.file?.fileName ?? '<unknown>';
        return `${file}: ${msg}`;
      })
      .join('; ');
  } finally {
    for (const key of activeKeys) compiler.overrides.delete(key);
  }
}

function runIsolatedProbe(
  mutantDir: string,
  statefulRuns: number,
  multiplier: number,
): Promise<ProbeOutput> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'adversarial/probe.ts'],
      {
        cwd: mutantDir,
        env: {
          ...process.env,
          CLAIMLINT_MUTANT_ROOT: mutantDir,
          CLAIMLINT_PROBE_STATEFUL_RUNS: String(statefulRuns),
          CLAIMLINT_PROBE_MULTIPLIER: String(multiplier),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      rejectPromise(new Error('Mutant probe timed out after 60s'));
    }, 60000);
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        rejectPromise(
          new Error(
            `Probe exited with ${code}: ${stderr.trim() || stdout.trim()}`,
          ),
        );
        return;
      }
      try {
        resolvePromise(JSON.parse(stdout) as ProbeOutput);
      } catch {
        rejectPromise(
          new Error(
            `Failed to parse probe output: ${stdout.slice(0, 300)} | stderr: ${stderr.slice(0, 300)}`,
          ),
        );
      }
    });
  });
}

async function linkDir(target: string, dest: string): Promise<void> {
  await symlink(
    target,
    dest,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
}

async function executeSingleMutant(
  mutant: MutantSpec,
  sourceSnapshot: Map<string, string>,
  compiler: BaselineCompiler,
  root: string,
  tempRoot: string,
  statefulRuns: number,
  multiplier: number,
): Promise<MutantResult> {
  const started = Date.now();
  const mutantDir = join(tempRoot, mutant.id);
  try {
    const mutatedContents = new Map<string, string>();
    for (const patch of mutant.patches) {
      if (patch.target === patch.replacement) {
        throw new MutationHarnessError(
          `Mutant ${mutant.id} has no-op patch in ${patch.file}`,
        );
      }
      const current =
        mutatedContents.get(patch.file) ?? sourceSnapshot.get(patch.file);
      if (current === undefined) {
        throw new MutationHarnessError(
          `Mutant ${mutant.id} references unknown source file ${patch.file}`,
        );
      }
      const normalized = current.replaceAll('\r\n', '\n');
      const firstIndex = normalized.indexOf(patch.target);
      if (firstIndex === -1) {
        throw new MutationHarnessError(
          `Mutant ${mutant.id} patch target not found in ${patch.file}`,
        );
      }
      const secondIndex = normalized.indexOf(patch.target, firstIndex + 1);
      if (secondIndex !== -1) {
        throw new MutationHarnessError(
          `Mutant ${mutant.id} patch target is ambiguous (appears multiple times) in ${patch.file}`,
        );
      }
      const updated =
        normalized.slice(0, firstIndex) +
        patch.replacement +
        normalized.slice(firstIndex + patch.target.length);
      mutatedContents.set(patch.file, updated);
    }

    const compileError = compileCheckMutant(compiler, mutatedContents);
    if (compileError !== undefined) {
      return {
        id: mutant.id,
        category: mutant.category,
        description: mutant.description,
        rationale: mutant.rationale,
        targetRule: mutant.targetRule,
        expectedStatus: mutant.expectedStatus,
        status: 'ERROR',
        killedBy: [],
        error: `TypeScript compilation failed (not counted as semantic kill): ${compileError}`,
        durationMs: Date.now() - started,
      };
    }

    await mkdir(mutantDir, { recursive: true });
    await Promise.all([
      cp(join(root, 'src'), join(mutantDir, 'src'), { recursive: true }),
      cp(join(root, 'adversarial'), join(mutantDir, 'adversarial'), {
        recursive: true,
      }),
      cp(join(root, 'tsconfig.json'), join(mutantDir, 'tsconfig.json')),
      cp(join(root, 'package.json'), join(mutantDir, 'package.json')),
      linkDir(join(root, 'node_modules'), join(mutantDir, 'node_modules')),
      linkDir(join(root, 'conformance'), join(mutantDir, 'conformance')),
      linkDir(join(root, 'examples'), join(mutantDir, 'examples')),
    ]);

    for (const [relPath, content] of mutatedContents) {
      const targetPath = join(mutantDir, relPath);
      await mkdir(dirname(targetPath), { recursive: true });
      await writeFile(targetPath, content, 'utf8');
    }

    const probe = await runIsolatedProbe(mutantDir, statefulRuns, multiplier);
    const killedBy = (
      Object.entries(probe.layers) as [
        DetectionLayer,
        { killed: boolean; reason?: string },
      ][]
    )
      .filter(([, outcome]) => outcome.killed)
      .map(([layer]) => layer)
      .sort(lexical);

    return {
      id: mutant.id,
      category: mutant.category,
      description: mutant.description,
      rationale: mutant.rationale,
      targetRule: mutant.targetRule,
      expectedStatus: mutant.expectedStatus,
      status: killedBy.length > 0 ? 'KILLED' : 'SURVIVED',
      killedBy,
      layerOutcomes: probe.layers,
      durationMs: Date.now() - started,
    };
  } catch (error) {
    return {
      id: mutant.id,
      category: mutant.category,
      description: mutant.description,
      rationale: mutant.rationale,
      targetRule: mutant.targetRule,
      expectedStatus: mutant.expectedStatus,
      status: 'ERROR',
      killedBy: [],
      error: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - started,
    };
  }
}

export interface MutationRunOptions {
  manifestPath?: string;
  mutationId?: string;
  concurrency?: number;
  statefulRuns?: number;
  multiplier?: number;
}

export async function runMutationSuite(
  options: MutationRunOptions = {},
): Promise<MutationReport> {
  const started = Date.now();
  const root = repoRoot();
  const manifestPath = resolvePath(
    options.manifestPath ?? defaultManifestPath(),
  );
  let manifestRaw: unknown;
  try {
    manifestRaw = JSON.parse(await readFile(manifestPath, 'utf8')) as unknown;
  } catch (error) {
    throw new MutationHarnessError(
      `Failed to read mutation manifest ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const parsed = MutationManifestSchema.safeParse(manifestRaw);
  if (!parsed.success) {
    throw new MutationHarnessError(
      `Invalid mutation manifest: ${parsed.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`,
    );
  }
  const manifest = parsed.data;
  const seenIds = new Set<string>();
  for (const mutant of manifest.mutants) {
    if (seenIds.has(mutant.id)) {
      throw new MutationHarnessError(`Duplicate mutant ID: ${mutant.id}`);
    }
    seenIds.add(mutant.id);
  }

  if (
    options.mutationId !== undefined &&
    !SAFE_MUTANT_ID.test(options.mutationId)
  ) {
    throw new MutationHarnessError(
      `Invalid mutant identifier: ${options.mutationId}`,
    );
  }

  const selected = [...manifest.mutants]
    .filter((m) => !options.mutationId || m.id === options.mutationId)
    .sort((a, b) => lexical(a.id, b.id));
  if (options.mutationId !== undefined && selected.length === 0) {
    throw new MutationHarnessError(`Unknown mutant ID: ${options.mutationId}`);
  }

  // Snapshot original src/ contents once before executing mutants
  const sourceFiles = new Set(
    selected.flatMap((m) => m.patches.map((p) => p.file)),
  );
  const sourceSnapshot = new Map<string, string>();
  for (const rel of sourceFiles) {
    try {
      sourceSnapshot.set(rel, await readFile(join(root, rel), 'utf8'));
    } catch {
      throw new MutationHarnessError(`Missing source target file: ${rel}`);
    }
  }

  const compiler = createBaselineCompiler(root);
  const tempRoot = await mkdtemp(join(tmpdir(), 'claimlint-mutations-'));
  const concurrency = Math.max(
    1,
    Math.min(
      options.concurrency ?? Math.max(4, Math.min(8, cpus().length)),
      selected.length,
    ),
  );
  const statefulRuns = options.statefulRuns ?? 350;
  const multiplier = options.multiplier ?? 1;

  try {
    const results: MutantResult[] = new Array<MutantResult>(selected.length);
    let nextIndex = 0;
    const worker = async () => {
      while (true) {
        const index = nextIndex++;
        if (index >= selected.length) break;
        results[index] = await executeSingleMutant(
          selected[index]!,
          sourceSnapshot,
          compiler,
          root,
          tempRoot,
          statefulRuns,
          multiplier,
        );
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    const sorted = [...results].sort((a, b) => lexical(a.id, b.id));
    const killed = sorted.filter((r) => r.status === 'KILLED').length;
    const survived = sorted.filter((r) => r.status === 'SURVIVED').length;
    const errored = sorted.filter((r) => r.status === 'ERROR').length;
    const validDenominator = killed + survived;
    const semanticMutationScore =
      validDenominator === 0
        ? 0
        : Math.round((killed / validDenominator) * 10000) / 100;

    return {
      catalogueVersion: manifest.catalogueVersion,
      total: sorted.length,
      killed,
      survived,
      errored,
      semanticMutationScore,
      multiLayerKills: sorted
        .filter((r) => r.status === 'KILLED' && r.killedBy.length > 1)
        .map((r) => r.id),
      singleLayerKills: sorted
        .filter((r) => r.status === 'KILLED' && r.killedBy.length === 1)
        .map((r) => ({ id: r.id, layer: r.killedBy[0]! })),
      durationMs: Date.now() - started,
      results: sorted,
    };
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const deep = args.includes('--deep') || process.env.CLAIMLINT_DEEP === '1';
  let mutationId: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--mutation') {
      mutationId = args[++i];
      if (!mutationId) {
        throw new MutationHarnessError('--mutation requires a mutant ID');
      }
    } else if (arg.startsWith('--mutation=')) {
      mutationId = arg.slice('--mutation='.length);
    } else if (arg !== '--json' && arg !== '--deep') {
      throw new MutationHarnessError(`Unknown flag: ${arg}`);
    }
  }

  const report = await runMutationSuite({
    ...(mutationId !== undefined ? { mutationId } : {}),
    statefulRuns: deep ? 400 : 80,
    multiplier: deep ? 2 : 1,
  });

  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const lines = [
      `ClaimLint semantic mutation suite v1 (catalogue ${report.catalogueVersion}, ${report.durationMs}ms)`,
      '',
    ];
    for (const r of report.results) {
      lines.push(
        `${r.status.padEnd(8)} ${r.id.padEnd(8)} ${r.description}${r.killedBy.length ? ` [${r.killedBy.join(', ')}]` : ''}`,
      );
      if (r.error) lines.push(`  ERROR: ${r.error}`);
    }
    lines.push(
      '',
      `${report.killed} killed`,
      `${report.survived} survived`,
      `${report.errored} errored`,
      `Semantic mutation score: ${report.semanticMutationScore}%`,
      `Multi-layer kills: ${report.multiLayerKills.length}`,
      `Single-layer kills: ${report.singleLayerKills.map((s) => `${s.id}(${s.layer})`).join(', ') || 'none'}`,
    );
    process.stdout.write(`${lines.join('\n')}\n`);
  }

  const mismatch = report.results.some(
    (r) => r.status === 'ERROR' || r.status !== r.expectedStatus,
  );
  if (mismatch) process.exitCode = 1;
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()
) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(
      `Mutation harness error: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
  }
}

import type { BuildEdits } from './builder';
import type { SignResult, SignSpec } from './signing';
import type { PdfTask } from './pdf-task';
import type { PageItem, SourceDoc } from './types';
import { LIMITS, type LimitsConfig } from './limits';
import { ProcessingBudget, runIsolated } from './resources';

function run<Result>(task: PdfTask, budget: ProcessingBudget): Promise<Result> {
  return runIsolated<PdfTask, Result>(
    () => new Worker(new URL('./pdf-worker.ts', import.meta.url), { type: 'module' }),
    task,
    budget,
  );
}

export async function loadSource(
  name: string,
  bytes: Uint8Array,
  limits: LimitsConfig = LIMITS,
  budget = new ProcessingBudget(`Loading "${name}"`, limits),
): Promise<SourceDoc> {
  const source = await run<SourceDoc>({ kind: 'load', name, bytes, limits }, budget);
  // Each worker starts its own counter, so IDs must be allocated in the workspace.
  return { ...source, id: crypto.randomUUID() };
}

export function buildPdf(
  sources: SourceDoc[],
  pages: PageItem[],
  edits?: BuildEdits,
  limits: LimitsConfig = LIMITS,
): Promise<{ bytes: Uint8Array; pageCount: number; warnings: string[] }> {
  const needed = new Set(pages.map((page) => page.sourceId));
  return run(
    { kind: 'build', sources: sources.filter((source) => needed.has(source.id)), pages, edits, limits },
    new ProcessingBudget('Building the PDF', limits),
  );
}

export function signPdf(bytes: Uint8Array, spec: SignSpec, limits: LimitsConfig = LIMITS): Promise<SignResult> {
  return run({ kind: 'sign', bytes, spec, limits }, new ProcessingBudget('Signing the PDF', limits));
}

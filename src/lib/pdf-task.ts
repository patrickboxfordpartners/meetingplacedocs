import { buildPdf, loadSource, type BuildEdits } from './builder';
import { signPdf, type SignSpec } from './signing';
import type { LimitsConfig } from './limits';
import { checkOutputSize } from './resources';
import type { PageItem, SourceDoc } from './types';

export type PdfTask =
  | { kind: 'load'; name: string; bytes: Uint8Array; limits: LimitsConfig }
  | { kind: 'build'; sources: SourceDoc[]; pages: PageItem[]; edits?: BuildEdits; limits: LimitsConfig }
  | { kind: 'sign'; bytes: Uint8Array; spec: SignSpec; limits: LimitsConfig };

export async function executePdfTask(task: PdfTask) {
  if (task.kind === 'load') {
    const source = await loadSource(task.name, task.bytes);
    if (source.pageCount > task.limits.maxTotalPages) {
      throw new Error(`"${task.name}" exceeds the page-count limit (${task.limits.maxTotalPages} pages total).`);
    }
    return source;
  }
  const result = task.kind === 'build'
    ? await buildPdf(task.sources, task.pages, task.edits)
    : await signPdf(task.bytes, task.spec);
  checkOutputSize(result.bytes, task.limits);
  return result;
}

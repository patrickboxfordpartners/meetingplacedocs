/**
 * AcroForm detection and output recreation.
 *
 * `copyPagesFrom` copies pages and their widget annotations, but not the
 * document-level AcroForm dictionary — so a merged output would show the
 * fields but they would be dead. To keep filled forms interactive, the
 * build recreates every fillable field of the included sources and draws
 * its widgets at the same spots on the copied pages.
 */
import type { PDF } from '@libpdf/core';
import type { FormFieldMeta, FormValues, FormWidgetMeta, PageItem, SourceDoc } from './types';

/** Rect as reported by a widget: [x1, y1, x2, y2] or {x, y, width, height}. */
function normalizeRect(rect: unknown): { x: number; y: number; width: number; height: number } {
  if (Array.isArray(rect)) {
    const [x1, y1, x2, y2] = rect as number[];
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
  }
  const r = rect as { x: number; y: number; width: number; height: number };
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}

/**
 * Read the fillable fields of a loaded document. Signature and button
 * fields are skipped: they are not fillable in this UI. Fields whose
 * widgets cannot be mapped to a page are skipped as well.
 */
export async function detectFormFields(pdf: PDF): Promise<FormFieldMeta[]> {
  const form = await pdf.getForm();
  if (!form) return [];
  const indexByRef = new Map(pdf.getPages().map((p, i) => [String(p.ref), i]));
  const fields: FormFieldMeta[] = [];

  for (const field of form.getFields()) {
    const type = (field as { type?: string }).type;
    if (type !== 'text' && type !== 'checkbox' && type !== 'radio' && type !== 'dropdown' && type !== 'listbox') {
      continue;
    }
    const widgets: FormWidgetMeta[] = [];
    for (const widget of field.getWidgets()) {
      const pageIndex = indexByRef.get(String(widget.pageRef));
      if (pageIndex === undefined) continue;
      let onValue: string | undefined;
      if (type === 'checkbox' || type === 'radio') {
        try {
          onValue = widget.getOnValue() ?? undefined;
        } catch {
          onValue = undefined;
        }
      }
      widgets.push({ pageIndex, rect: normalizeRect(widget.rect), onValue });
    }
    if (widgets.length === 0) continue;

    if (type === 'text') {
      const f = field as unknown as { getValue(): string; isMultiline: boolean; maxLength: number | null };
      fields.push({
        name: field.name,
        type,
        multiline: f.isMultiline,
        maxLength: f.maxLength ?? undefined,
        widgets,
        value: f.getValue() ?? '',
      });
    } else if (type === 'checkbox') {
      const f = field as unknown as { isChecked(): boolean };
      fields.push({ name: field.name, type, widgets, value: f.isChecked() });
    } else if (type === 'radio') {
      const f = field as unknown as { getValue(): string | null; getOptions(): string[] };
      fields.push({ name: field.name, type, options: f.getOptions(), widgets, value: f.getValue() });
    } else if (type === 'dropdown') {
      const f = field as unknown as { getValue(): string; getOptions(): { value: string }[] };
      fields.push({
        name: field.name,
        type,
        options: f.getOptions().map((o) => o.value),
        widgets,
        value: f.getValue(),
      });
    } else {
      const f = field as unknown as { getValue(): string[]; getOptions(): { value: string }[]; isMultiSelect: boolean };
      fields.push({
        name: field.name,
        type,
        options: f.getOptions().map((o) => o.value),
        multiSelect: f.isMultiSelect,
        widgets,
        value: f.getValue(),
      });
    }
  }
  return fields;
}

interface FieldJob {
  source: SourceDoc;
  field: FormFieldMeta;
  targets: { pageIndex: number; rect: FormWidgetMeta['rect']; onValue?: string }[];
}

/**
 * Recreate the fillable fields of the included sources on the output
 * document and apply the user's values (falling back to the value the
 * field had on load). Fields whose pages are not in the output are
 * dropped. Per-field failures are collected as warnings, not thrown:
 * one odd field must not sink the whole build.
 */
export async function applyFormToOutput(
  out: PDF,
  sources: SourceDoc[],
  ordered: PageItem[],
  formValues: FormValues
): Promise<string[]> {
  const warnings: string[] = [];
  const jobs: FieldJob[] = [];
  for (const source of sources) {
    for (const field of source.formFields ?? []) {
      const targets: FieldJob['targets'] = [];
      for (const widget of field.widgets) {
        ordered.forEach((page, outIndex) => {
          if (page.sourceId === source.id && page.sourceIndex === widget.pageIndex) {
            targets.push({ pageIndex: outIndex, rect: widget.rect, onValue: widget.onValue });
          }
        });
      }
      if (targets.length > 0) jobs.push({ source, field, targets });
    }
  }
  if (jobs.length === 0) return warnings;

  const form = out.getOrCreateForm();
  const usedNames = new Set<string>();
  for (const job of jobs) {
    let name = job.field.name;
    if (usedNames.has(name)) {
      let i = 2;
      while (usedNames.has(`${name} (${i})`)) i += 1;
      warnings.push(`Two sources have a field named "${name}" — the second one was renamed "${name} (${i})".`);
      name = `${name} (${i})`;
    }
    usedNames.add(name);
    const value = formValues[`${job.source.id}|${job.field.name}`] ?? job.field.value;
    try {
      switch (job.field.type) {
        case 'text': {
          const f = form.createTextField(name, {
            ...(job.field.multiline ? { multiline: true } : {}),
            ...(job.field.maxLength ? { maxLength: job.field.maxLength } : {}),
          });
          for (const t of job.targets) await out.getPage(t.pageIndex)!.drawField(f, t.rect);
          if (typeof value === 'string' && value) f.setValue(value);
          break;
        }
        case 'checkbox': {
          const f = form.createCheckbox(name, { onValue: job.field.widgets[0]?.onValue ?? 'Yes' });
          for (const t of job.targets) await out.getPage(t.pageIndex)!.drawField(f, t.rect);
          if (value === true) f.check();
          else f.uncheck();
          break;
        }
        case 'radio': {
          const f = form.createRadioGroup(name, { options: job.field.options ?? [] });
          for (const t of job.targets) {
            await out.getPage(t.pageIndex)!.drawField(f, { ...t.rect, option: t.onValue });
          }
          if (typeof value === 'string' && value) f.setValue(value);
          break;
        }
        case 'dropdown': {
          const f = form.createDropdown(name, { options: job.field.options ?? [] });
          for (const t of job.targets) await out.getPage(t.pageIndex)!.drawField(f, t.rect);
          if (typeof value === 'string' && value) f.setValue(value);
          break;
        }
        case 'listbox': {
          const f = form.createListbox(name, {
            options: job.field.options ?? [],
            multiSelect: !!job.field.multiSelect,
          });
          for (const t of job.targets) await out.getPage(t.pageIndex)!.drawField(f, t.rect);
          if (Array.isArray(value) && value.length > 0) f.setValue(value);
          break;
        }
      }
    } catch (err) {
      warnings.push(
        `The form field "${job.field.name}" could not be carried over: ${(err as Error)?.message ?? 'unknown error'}.`
      );
    }
  }
  return warnings;
}

import { describe, expect, it } from 'vitest';
import { PDF } from '@libpdf/core';
import { buildPdf, loadSource } from '../src/lib/builder';
import { detectFormFields } from '../src/lib/forms';
import { pageId } from '../src/lib/model';
import type { PageItem, SourceDoc } from '../src/lib/types';

/**
 * Form detection and fill round-trip. Fixtures are built with the form API
 * itself, so the tests exercise the same widget/rect machinery the app uses
 * on real fillable PDFs.
 */

async function makeFormSource(): Promise<Uint8Array> {
  const pdf = PDF.create();
  const p1 = pdf.addPage({ width: 612, height: 792 });
  const p2 = pdf.addPage({ width: 612, height: 792 });
  const form = pdf.getOrCreateForm();

  const name = form.createTextField('fullName', { defaultValue: 'Jane Doe' });
  await p1.drawField(name, { x: 50, y: 700, width: 200, height: 20 });

  const agree = form.createCheckbox('agree', { defaultChecked: false });
  await p1.drawField(agree, { x: 50, y: 650, width: 15, height: 15 });

  const pay = form.createRadioGroup('payment', { options: ['Card', 'Cash'] });
  await p2.drawField(pay, { x: 50, y: 550, width: 14, height: 14, option: 'Card' });
  await p2.drawField(pay, { x: 50, y: 520, width: 14, height: 14, option: 'Cash' });

  const country = form.createDropdown('country', { options: ['US', 'CA', 'FR'], defaultValue: 'CA' });
  await p2.drawField(country, { x: 50, y: 470, width: 120, height: 20 });

  return pdf.save();
}

function items(source: SourceDoc, indices: number[]): PageItem[] {
  return indices.map((i) => ({
    id: pageId(source.id, i),
    sourceId: source.id,
    sourceIndex: i,
    rotation: 0 as const,
    originalRotation: 0 as const,
  }));
}

describe('detectFormFields', () => {
  it('reads fillable fields with types, options, values, and widget pages', async () => {
    const pdf = await PDF.load(await makeFormSource());
    const fields = await detectFormFields(pdf);
    const byName = new Map(fields.map((f) => [f.name, f]));

    expect(byName.get('fullName')).toMatchObject({ type: 'text', value: 'Jane Doe' });
    expect(byName.get('fullName')?.widgets[0]).toMatchObject({ pageIndex: 0, rect: { x: 50, y: 700, width: 200, height: 20 } });

    expect(byName.get('agree')).toMatchObject({ type: 'checkbox', value: false });

    expect(byName.get('payment')).toMatchObject({ type: 'radio', options: ['Card', 'Cash'] });
    expect(byName.get('payment')?.widgets.map((w) => [w.pageIndex, w.onValue])).toEqual([
      [1, 'Card'],
      [1, 'Cash'],
    ]);

    expect(byName.get('country')).toMatchObject({ type: 'dropdown', options: ['US', 'CA', 'FR'], value: 'CA' });
  });
});

describe('buildPdf with forms', () => {
  it('recreates the form interactively and applies the user values', async () => {
    const source = await loadSource('form.pdf', await makeFormSource());
    expect(source.formFields?.map((f) => f.name).sort()).toEqual(['agree', 'country', 'fullName', 'payment']);

    const { bytes, warnings } = await buildPdf([source], items(source, [0, 1]), {
      formValues: {
        [`${source.id}|fullName`]: 'Ada Lovelace',
        [`${source.id}|agree`]: true,
        [`${source.id}|payment`]: 'Cash',
        [`${source.id}|country`]: 'FR',
      },
    });
    expect(warnings).toEqual([]);

    const form = await (await PDF.load(bytes)).getForm();
    expect(form?.getTextField('fullName')?.getValue()).toBe('Ada Lovelace');
    expect(form?.getCheckbox('agree')?.isChecked()).toBe(true);
    expect(form?.getRadioGroup('payment')?.getValue()).toBe('Cash');
    expect(form?.getDropdown('country')?.getValue()).toBe('FR');
  });

  it('keeps the loaded values when the user changed nothing', async () => {
    const source = await loadSource('form.pdf', await makeFormSource());
    const { bytes } = await buildPdf([source], items(source, [0, 1]));
    const form = await (await PDF.load(bytes)).getForm();
    expect(form?.getTextField('fullName')?.getValue()).toBe('Jane Doe');
    expect(form?.getDropdown('country')?.getValue()).toBe('CA');
    expect(form?.getCheckbox('agree')?.isChecked()).toBe(false);
  });

  it('drops fields whose pages are not in the output', async () => {
    const source = await loadSource('form.pdf', await makeFormSource());
    // Only page 1 (index 0): fullName and agree survive; payment and country are on page 2.
    const { bytes } = await buildPdf([source], items(source, [0]));
    const form = await (await PDF.load(bytes)).getForm();
    expect(form?.getFieldNames().sort()).toEqual(['agree', 'fullName']);
  });

  it('adds no AcroForm to documents that never had one', async () => {
    const plain = PDF.create();
    plain.addPage({ width: 612, height: 792 });
    const source = await loadSource('plain.pdf', await plain.save());
    const { bytes } = await buildPdf([source], items(source, [0]));
    expect(await (await PDF.load(bytes)).getForm()).toBeNull();
  });
});

import type { PlacementRect } from './signature-placement';

/** Absolute page rotation values stored in state (the UI's source of truth). */
export type Rotation = 0 | 90 | 180 | 270;

/** Fillable AcroForm field types. Signature and button fields are skipped. */
export type FormFieldType = 'text' | 'checkbox' | 'radio' | 'dropdown' | 'listbox';

export interface FormWidgetMeta {
  /** 0-based index of the source page the widget sits on */
  pageIndex: number;
  /** Widget rectangle in unrotated content space (points) */
  rect: PlacementRect;
  /** Export value of a checkbox/radio widget */
  onValue?: string;
}

export interface FormFieldMeta {
  name: string;
  type: FormFieldType;
  multiline?: boolean;
  maxLength?: number;
  /** Options for radio, dropdown, and listbox fields */
  options?: string[];
  multiSelect?: boolean;
  widgets: FormWidgetMeta[];
  /** Current value as loaded: string (text/radio/dropdown), boolean (checkbox), string[] (listbox) */
  value: string | boolean | string[] | null;
}

/** A loaded PDF source file held in memory. Never uploaded anywhere. */
export interface SourceDoc {
  id: string;
  name: string;
  bytes: Uint8Array;
  pageCount: number;
  /** Absolute rotation of each original page, aligned with sourceIndex. */
  pageRotations: Rotation[];
  /** Fillable AcroForm fields detected on load (empty when the file has none). */
  formFields?: FormFieldMeta[];
  /** Signed signature fields detected on load (absent when none are signed). */
  signedSignatureCount?: number;
}

/** A single page in the working set. Identities never change for a given source page. */
export interface PageItem {
  /** Stable id, e.g. "s1|0". Never reused across the lifetime of the working set. */
  id: string;
  sourceId: string;
  sourceIndex: number;
  /** Absolute rotation for the output PDF (0/90/180/270). */
  rotation: Rotation;
  /** Rotation of the source page as loaded. */
  originalRotation: Rotation;
}

/**
 * User-entered form values, keyed by `${sourceId}|${fieldName}`. Missing
 * keys fall back to the value the field had when the source was loaded.
 */
export type FormValues = Record<string, string | boolean | string[]>;

/** Text the user placed on a working page. Drawn onto the output at build time. */
export interface PlacedText {
  id: string;
  /** Working page id, e.g. "s1|0" */
  pageId: string;
  text: string;
  /** Font size in points */
  size: number;
  /** Bounding box in unrotated content space (points) */
  rect: PlacementRect;
  /**
   * When set (CSS hex color), the box is filled with this color before the
   * text is drawn, visually covering what is underneath. Visual only — the
   * covered content stays in the file. NOT redaction.
   */
  cover?: string;
}

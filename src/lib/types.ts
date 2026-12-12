/** Absolute page rotation values stored in state (the UI's source of truth). */
export type Rotation = 0 | 90 | 180 | 270;

/** A loaded PDF source file held in memory. Never uploaded anywhere. */
export interface SourceDoc {
  id: string;
  name: string;
  bytes: Uint8Array;
  pageCount: number;
  /** Absolute rotation of each original page, aligned with sourceIndex. */
  pageRotations: Rotation[];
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

export type RotationDir = 'up' | 'down';

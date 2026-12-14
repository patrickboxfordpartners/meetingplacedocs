/**
 * The export-time visual-replacement warning. The brief requires the
 * not-redaction warning at edit time AND at export time; this shared
 * component is the export-time instance (review dialog, extract/split
 * confirmation, and the signing flow).
 */
export default function CoverWarning() {
  return (
    <p className="cover-warn" role="note">
      This output includes <strong>visual replacement</strong>: covered content stays in the file
      and can still be selected, searched, or extracted. <strong>It is not redaction.</strong>
    </p>
  );
}

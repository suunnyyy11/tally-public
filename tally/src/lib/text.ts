const LABEL_MAX = 40;

/** A merchant, category or subscription name safe to show: control characters removed, at most 40 characters. */
export function cleanLabel(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX).trim();
}

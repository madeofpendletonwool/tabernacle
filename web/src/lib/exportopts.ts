// Print / PDF options, remembered in this browser. Kept separate from the
// PDF code so printing doesn't have to load jsPDF.

export interface ExportOptions {
  paper: 'letter' | 'a4';
  /** Body text size in points. */
  fontSize: number;
  columns: 1 | 2;
  diagrams: 'top' | 'appendix' | 'off';
  notes: boolean;
}

export const DEFAULT_EXPORT: ExportOptions = {
  // Letter in the US and Canada, A4 elsewhere.
  paper: /^en-(US|CA)$|^es-US$|^fr-CA$/.test(typeof navigator !== 'undefined' ? navigator.language : '') ? 'letter' : 'a4',
  fontSize: 11,
  columns: 1,
  diagrams: 'top',
  notes: true,
};

const KEY = 'sg.export';

export function loadExportOptions(): ExportOptions {
  try {
    return { ...DEFAULT_EXPORT, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { ...DEFAULT_EXPORT };
  }
}

export function saveExportOptions(o: ExportOptions) {
  localStorage.setItem(KEY, JSON.stringify(o));
}

/** "Artist - Title.pdf", safe for every filesystem. */
export function pdfFilename(title: string, artist?: string): string {
  const base = (artist ? `${artist} - ${title}` : title).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (base || 'Song').slice(0, 150) + '.pdf';
}

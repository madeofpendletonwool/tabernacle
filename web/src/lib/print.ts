// Browser printing. The print stylesheet (app.css) reads these attributes on
// <html>; Ctrl/Cmd+P uses the last saved options via the beforeprint hook.

import { loadExportOptions, saveExportOptions, type ExportOptions } from './exportopts';

export function applyPrintOptions(o: ExportOptions) {
  const html = document.documentElement;
  html.dataset.printCols = String(o.columns);
  html.dataset.printDiagrams = o.diagrams;
  html.dataset.printNotes = o.notes ? '1' : '0';
  html.style.setProperty('--print-fs', `${o.fontSize}pt`);
  let style = document.getElementById('sg-page-style');
  if (!style) {
    style = document.createElement('style');
    style.id = 'sg-page-style';
    document.head.appendChild(style);
  }
  style.textContent = `@page { size: ${o.paper === 'a4' ? 'A4' : 'letter'}; margin: 14mm 14mm 16mm; }`;
}

export function installPrintHook() {
  applyPrintOptions(loadExportOptions());
  addEventListener('beforeprint', () => applyPrintOptions(loadExportOptions()));
}

export function printWith(o: ExportOptions) {
  saveExportOptions(o);
  applyPrintOptions(o);
  // Let any dialog close first so it isn't in the printout.
  setTimeout(() => print(), 60);
}

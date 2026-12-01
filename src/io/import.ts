import { importCsv, type CsvImportOptions, type ImportResult } from './csv-import.ts';
import { importXes } from './xes.ts';

export type ImportOptions = CsvImportOptions;

export function detectFormat(path: string): 'csv' | 'xes' {
  const lower = path.toLowerCase().replace(/\.gz$/, '');
  if (lower.endsWith('.xes')) return 'xes';
  if (lower.endsWith('.csv') || lower.endsWith('.txt') || lower.endsWith('.tsv')) return 'csv';
  throw new Error(`unsupported file type: ${path}; expected .csv, .tsv, .xes (optionally .gz)`);
}

export function importLog(path: string, options: ImportOptions = {}): Promise<ImportResult> {
  if (detectFormat(path) === 'xes') {
    return importXes(path, {
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(options.sortByTimestamp !== undefined ? { sortByTimestamp: options.sortByTimestamp } : {}),
    });
  }
  return importCsv(path, options);
}

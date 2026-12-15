import { ApiError, invalidResponse, isGuid, requestFile } from './http.ts';

const csvHeader = new TextEncoder().encode('\uFEFFРаздел;Код;Показатель;Год;Единица;Значение;Состояние\r\n');

export interface FinancialCsvFile {
  blob: Blob;
  fileName: string;
}

function downloadName(id: string, disposition: string | null): string {
  const fallback = `urbansketch-${id.toLowerCase()}.csv`;
  if (!disposition || !/^attachment(?:\s*;|$)/i.test(disposition)) return fallback;
  const extended = /(?:^|;)\s*filename\*\s*=\s*UTF-8'[^']*'([^;\s]+)/i.exec(disposition)?.[1];
  if (extended) {
    try {
      const decoded = decodeURIComponent(extended);
      if (decoded.toLowerCase() === fallback) return decoded;
    } catch { /* The regular filename or the model UUID is sufficient. */ }
  }
  const ordinary = /(?:^|;)\s*filename\s*=\s*(?:"([^"]*)"|([^;\s]+))/i.exec(disposition);
  const name = ordinary?.[1] ?? ordinary?.[2];
  return name?.toLowerCase() === fallback ? name : fallback;
}

export async function getFinancialCsv(id: string, signal?: AbortSignal): Promise<FinancialCsvFile> {
  if (!isGuid(id) || id === '00000000-0000-0000-0000-000000000000')
    throw new ApiError('invalid-request', 'Выберите финансовую модель.');
  const { blob, disposition } = await requestFile(`/financial-models/${id}/export.csv`, 'text/csv', signal);
  const prefix = new Uint8Array(await blob.slice(0, csvHeader.length).arrayBuffer());
  if (prefix.length !== csvHeader.length || blob.size <= csvHeader.length ||
    !csvHeader.every((byte, index) => byte === prefix[index])) throw invalidResponse();
  return { blob, fileName: downloadName(id, disposition) };
}

export function startCsvDownload({ blob, fileName }: FinancialCsvFile): void {
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  try {
    link.href = url;
    link.download = fileName;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    // Let Chrome's download process open the blob before releasing our URL.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

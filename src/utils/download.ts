import { downloadRawEmail } from "../lib/api.ts";

export function saveBlobAsFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export async function downloadEmailEml(id: number): Promise<void> {
  const blob = await downloadRawEmail(id);
  saveBlobAsFile(blob, `${id}.eml`);
}

export async function downloadAssetBytes(downloadUrl: string | undefined, signal?: AbortSignal): Promise<Uint8Array> {
  if (!downloadUrl) throw new Error("No download URL available for this asset.");
  const response = await fetch(downloadUrl, { signal });
  if (!response.ok) throw new Error(`Asset download failed with ${response.status}.`);
  return new Uint8Array(await response.arrayBuffer());
}

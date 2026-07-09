// collectAssets.ts — resolves inserted-image object bytes into an `AssetSource` for `exportPdf`
// (WS2/WS3). `AssetSource.get` is synchronous (§ exportPdf.ts), so every referenced image's bytes
// must be pre-fetched first. Shared by ExportDialog and CompressPdfDialog (Task 5) so both compose
// the CURRENT PROJECT the exact same way — one honest pipeline, no drift.
import type { AssetSource } from '@pdfsuite/pdf-engine';
import type { DocObject } from '@pdfsuite/shared';
import { projectsApi } from '../../api/client';

export async function collectImageAssets(projectId: string, objects: DocObject[]): Promise<AssetSource> {
  const assetBytes = new Map<string, { bytes: Uint8Array; mime: 'image/png' | 'image/jpeg' }>();
  const needed = new Set<string>();
  for (const o of objects) if (o.type === 'image') needed.add(o.processedAssetId ?? o.asset.assetId);
  for (const assetId of needed) {
    const buf = await projectsApi.getAssetContent(projectId, assetId);
    const owner = objects.find(
      (o): o is Extract<typeof o, { type: 'image' }> =>
        o.type === 'image' && (o.processedAssetId ?? o.asset.assetId) === assetId,
    );
    // A processed derivative's mime comes from its recorded `compression.format`, NOT the original
    // `asset.mime` (a PNG-sourced image compressed by the image panel is JPEG bytes — labelling
    // those image/png would make pdf-lib's embedPng throw). Only 'jpeg' is producible today
    // ('webp' is schema-reserved and pdf-lib cannot embed it), so anything other than an original
    // asset maps to image/jpeg even if compression is absent.
    const mime: 'image/png' | 'image/jpeg' =
      owner && owner.processedAssetId === assetId ? 'image/jpeg' : owner?.asset.mime ?? 'image/png';
    assetBytes.set(assetId, { bytes: new Uint8Array(buf), mime });
  }
  return { get: (id) => assetBytes.get(id) };
}

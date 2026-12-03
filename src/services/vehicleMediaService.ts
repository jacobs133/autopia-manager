import { getSupabaseClient } from './supabaseClient';
import type { SellerVehicleImage, VehicleImageCategory } from '../types/vehicles';

export const VEHICLE_IMAGES_BUCKET = 'vehicle-images';
const MAX_RAW_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/avif',
]);

export function isSchemaMissingError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const msg = (err.message || '').toLowerCase();
  return (
    err.code === 'PGRST205' ||
    err.code === '42P01' ||
    err.code === '42703' ||
    msg.includes('could not find the table') ||
    msg.includes('does not exist') ||
    msg.includes('bucket not found')
  );
}

export function validateVehicleImageFile(file: File): { valid: boolean; error?: string } {
  if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type.toLowerCase())) {
    return {
      valid: false,
      error: `Formato non supportato (${file.type || 'sconosciuto'}). Usa JPG, PNG, WebP o AVIF.`,
    };
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    return {
      valid: false,
      error: `Immagine troppo pesante (${(file.size / (1024 * 1024)).toFixed(1)} MB). Limite massimo 10 MB.`,
    };
  }
  return { valid: true };
}

/**
 * Ridimensiona e ottimizza lato client le foto scattate in piazzale (max 1600px)
 * riducendo banda e spazio di archiviazione senza alterare la leggibilità dei dettagli.
 */
async function optimizeImageForUpload(file: File): Promise<{ blob: Blob; ext: string; contentType: string }> {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof createImageBitmap !== 'function') {
    const fallbackExt = file.name.split('.').pop()?.toLowerCase() || 'jpg';
    return { blob: file, ext: fallbackExt, contentType: file.type || 'image/jpeg' };
  }

  try {
    const bitmap = await createImageBitmap(file);
    const maxDim = 1600;
    let width = bitmap.width;
    let height = bitmap.height;

    if (width > maxDim || height > maxDim) {
      const ratio = Math.min(maxDim / width, maxDim / height);
      width = Math.max(1, Math.round(width * ratio));
      height = Math.max(1, Math.round(height * ratio));
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return { blob: file, ext: 'jpg', contentType: file.type || 'image/jpeg' };
    }

    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    const targetType = file.type === 'image/png' ? 'image/webp' : 'image/jpeg';
    const targetExt = targetType === 'image/webp' ? 'webp' : 'jpg';

    const encoded = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((res) => resolve(res), targetType, 0.86);
    });

    if (encoded && encoded.size > 0) {
      return { blob: encoded, ext: targetExt, contentType: targetType };
    }
  } catch {
    // Fallback al file originale in caso di codec non decodificabile via canvas
  }

  const fallbackExt = file.name.split('.').pop()?.toLowerCase() || 'jpg';
  return { blob: file, ext: fallbackExt, contentType: file.type || 'image/jpeg' };
}

/**
 * Recupera le fotografie categorizzate del veicolo, con fallback automatico
 * al campo `photo_url` se la tabella `seller_vehicle_images` non è ancora popolata o migrata.
 */
export async function fetchVehicleImages(
  vehicleId: string,
  fallbackPhotoUrl?: string | null,
  sellerId?: string
): Promise<{ data: SellerVehicleImage[]; tableMissing: boolean; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: [], tableMissing: false, error: 'Client Supabase non inizializzato' };
  }

  try {
    const { data, error } = await client
      .from('seller_vehicle_images')
      .select('*')
      .eq('seller_vehicle_id', vehicleId)
      .order('is_cover', { ascending: false })
      .order('position', { ascending: true })
      .order('created_at', { ascending: true });

    if (error) {
      if (isSchemaMissingError(error)) {
        const legacy: SellerVehicleImage[] = fallbackPhotoUrl
          ? [
              {
                id: `legacy-${vehicleId}`,
                seller_vehicle_id: vehicleId,
                seller_id: sellerId || '',
                category: 'front',
                url: fallbackPhotoUrl,
                storage_path: null,
                caption: 'Foto principale veicolo',
                is_cover: true,
                position: 0,
                created_at: new Date().toISOString(),
              },
            ]
          : [];
        return { data: legacy, tableMissing: true, error: null };
      }
      return { data: [], tableMissing: false, error: error.message };
    }

    if ((!data || data.length === 0) && fallbackPhotoUrl) {
      return {
        data: [
          {
            id: `legacy-${vehicleId}`,
            seller_vehicle_id: vehicleId,
            seller_id: sellerId || '',
            category: 'front',
            url: fallbackPhotoUrl,
            storage_path: null,
            caption: 'Foto principale veicolo',
            is_cover: true,
            position: 0,
            created_at: new Date().toISOString(),
          },
        ],
        tableMissing: false,
        error: null,
      };
    }

    return { data: data || [], tableMissing: false, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Errore lettura galleria fotografica';
    return { data: [], tableMissing: false, error: msg };
  }
}

async function syncVehicleCoverPhotoUrl(
  sellerId: string,
  vehicleId: string,
  coverUrl: string | null
): Promise<void> {
  const client = getSupabaseClient();
  if (!client) return;
  await client
    .from('seller_vehicles')
    .update({ photo_url: coverUrl, updated_at: new Date().toISOString() })
    .eq('id', vehicleId)
    .eq('seller_id', sellerId);
}

/**
 * Carica una fotografia su Supabase Storage (`vehicle-images`) e la registra in `seller_vehicle_images`.
 */
export async function uploadVehiclePhoto(params: {
  sellerId: string;
  vehicleId: string;
  file: File;
  category: VehicleImageCategory;
  caption?: string | null;
  isCover?: boolean;
  position?: number;
}): Promise<{ data: SellerVehicleImage | null; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: null, error: 'Client Supabase non disponibile' };
  }

  const validation = validateVehicleImageFile(params.file);
  if (!validation.valid) {
    return { data: null, error: validation.error || 'File immagine non valido' };
  }

  try {
    const optimized = await optimizeImageForUpload(params.file);
    const uniqueSuffix =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const storagePath = `${params.sellerId}/${params.vehicleId}/${uniqueSuffix}.${optimized.ext}`;

    const { error: uploadErr } = await client.storage
      .from(VEHICLE_IMAGES_BUCKET)
      .upload(storagePath, optimized.blob, {
        contentType: optimized.contentType,
        upsert: false,
      });

    if (uploadErr) {
      if (isSchemaMissingError(uploadErr)) {
        return {
          data: null,
          error:
            'Bucket Storage "vehicle-images" non ancora configurato su Supabase. Esegui la migrazione SQL o inserisci un URL immagine diretto.',
        };
      }
      return { data: null, error: `Upload immagine fallito: ${uploadErr.message}` };
    }

    const { data: publicUrlObj } = client.storage
      .from(VEHICLE_IMAGES_BUCKET)
      .getPublicUrl(storagePath);

    const publicUrl = publicUrlObj.publicUrl;

    if (params.isCover) {
      await client
        .from('seller_vehicle_images')
        .update({ is_cover: false })
        .eq('seller_vehicle_id', params.vehicleId)
        .eq('seller_id', params.sellerId);
    }

    const { data: inserted, error: dbErr } = await client
      .from('seller_vehicle_images')
      .insert({
        seller_id: params.sellerId,
        seller_vehicle_id: params.vehicleId,
        category: params.category,
        url: publicUrl,
        storage_path: storagePath,
        caption: params.caption?.trim() || null,
        is_cover: Boolean(params.isCover),
        position: params.position ?? 0,
      })
      .select('*')
      .single();

    if (dbErr) {
      if (isSchemaMissingError(dbErr) && params.isCover) {
        await syncVehicleCoverPhotoUrl(params.sellerId, params.vehicleId, publicUrl);
        return {
          data: {
            id: `cover-${params.vehicleId}`,
            seller_id: params.sellerId,
            seller_vehicle_id: params.vehicleId,
            category: params.category,
            url: publicUrl,
            storage_path: storagePath,
            caption: params.caption?.trim() || null,
            is_cover: true,
            position: 0,
            created_at: new Date().toISOString(),
          },
          error: null,
        };
      }
      return { data: null, error: `Errore salvataggio riferimento foto: ${dbErr.message}` };
    }

    if (params.isCover || (params.position ?? 0) === 0) {
      await syncVehicleCoverPhotoUrl(params.sellerId, params.vehicleId, publicUrl);
    }

    return { data: inserted, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Eccezione imprevista durante caricamento foto';
    return { data: null, error: msg };
  }
}

/**
 * Registra una fotografia tramite URL HTTPS (compatibile sia con galleria multi-foto sia con legacy photo_url).
 */
export async function addVehiclePhotoByUrl(params: {
  sellerId: string;
  vehicleId: string;
  url: string;
  category: VehicleImageCategory;
  caption?: string | null;
  isCover?: boolean;
  position?: number;
}): Promise<{ data: SellerVehicleImage | null; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: null, error: 'Client Supabase non disponibile' };
  }

  const trimmedUrl = params.url.trim();
  try {
    const parsed = new URL(trimmedUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return { data: null, error: "L'URL immagine deve iniziare con https:// o http://" };
    }
  } catch {
    return { data: null, error: 'Formato URL immagine non valido' };
  }

  try {
    if (params.isCover) {
      await client
        .from('seller_vehicle_images')
        .update({ is_cover: false })
        .eq('seller_vehicle_id', params.vehicleId)
        .eq('seller_id', params.sellerId);
    }

    const { data, error } = await client
      .from('seller_vehicle_images')
      .insert({
        seller_id: params.sellerId,
        seller_vehicle_id: params.vehicleId,
        category: params.category,
        url: trimmedUrl,
        storage_path: null,
        caption: params.caption?.trim() || null,
        is_cover: Boolean(params.isCover),
        position: params.position ?? 0,
      })
      .select('*')
      .single();

    if (error) {
      if (isSchemaMissingError(error)) {
        await syncVehicleCoverPhotoUrl(params.sellerId, params.vehicleId, trimmedUrl);
        return {
          data: {
            id: `legacy-${params.vehicleId}`,
            seller_id: params.sellerId,
            seller_vehicle_id: params.vehicleId,
            category: params.category,
            url: trimmedUrl,
            storage_path: null,
            caption: params.caption?.trim() || null,
            is_cover: true,
            position: 0,
            created_at: new Date().toISOString(),
          },
          error: null,
        };
      }
      return { data: null, error: error.message };
    }

    if (params.isCover || (params.position ?? 0) === 0) {
      await syncVehicleCoverPhotoUrl(params.sellerId, params.vehicleId, trimmedUrl);
    }

    return { data, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Errore salvataggio URL foto';
    return { data: null, error: msg };
  }
}

export async function updateVehicleImageMeta(
  sellerId: string,
  imageId: string,
  updates: {
    category?: VehicleImageCategory;
    caption?: string | null;
    position?: number;
  }
): Promise<{ data: SellerVehicleImage | null; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) return { data: null, error: 'Client Supabase non disponibile' };
  if (imageId.startsWith('legacy-') || imageId.startsWith('cover-')) {
    return { data: null, error: 'Esegui la migrazione SQL per gestire i metadati multi-foto.' };
  }

  try {
    const { data, error } = await client
      .from('seller_vehicle_images')
      .update({
        ...(updates.category ? { category: updates.category } : {}),
        ...(updates.caption !== undefined ? { caption: updates.caption?.trim() || null } : {}),
        ...(updates.position !== undefined ? { position: updates.position } : {}),
      })
      .eq('id', imageId)
      .eq('seller_id', sellerId)
      .select('*')
      .single();

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err: unknown) {
    return { data: null, error: err instanceof Error ? err.message : 'Errore aggiornamento foto' };
  }
}

export async function setCoverVehicleImage(
  sellerId: string,
  vehicleId: string,
  image: SellerVehicleImage
): Promise<{ success: boolean; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) return { success: false, error: 'Client Supabase non disponibile' };

  try {
    if (!image.id.startsWith('legacy-') && !image.id.startsWith('cover-')) {
      await client
        .from('seller_vehicle_images')
        .update({ is_cover: false })
        .eq('seller_vehicle_id', vehicleId)
        .eq('seller_id', sellerId);

      const { error } = await client
        .from('seller_vehicle_images')
        .update({ is_cover: true })
        .eq('id', image.id)
        .eq('seller_id', sellerId);

      if (error) return { success: false, error: error.message };
    }

    await syncVehicleCoverPhotoUrl(sellerId, vehicleId, image.url);
    return { success: true, error: null };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : 'Errore impostazione copertina' };
  }
}

export async function deleteVehicleImage(
  sellerId: string,
  vehicleId: string,
  image: SellerVehicleImage
): Promise<{ success: boolean; nextCoverUrl: string | null; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) return { success: false, nextCoverUrl: null, error: 'Client Supabase non disponibile' };

  try {
    if (image.id.startsWith('legacy-') || image.id.startsWith('cover-')) {
      await syncVehicleCoverPhotoUrl(sellerId, vehicleId, null);
      return { success: true, nextCoverUrl: null, error: null };
    }

    if (image.storage_path) {
      await client.storage.from(VEHICLE_IMAGES_BUCKET).remove([image.storage_path]);
    }

    const { error } = await client
      .from('seller_vehicle_images')
      .delete()
      .eq('id', image.id)
      .eq('seller_id', sellerId);

    if (error) return { success: false, nextCoverUrl: null, error: error.message };

    const { data: remaining } = await client
      .from('seller_vehicle_images')
      .select('*')
      .eq('seller_vehicle_id', vehicleId)
      .eq('seller_id', sellerId)
      .order('is_cover', { ascending: false })
      .order('position', { ascending: true })
      .order('created_at', { ascending: true });

    let nextCoverUrl: string | null = null;
    if (remaining && remaining.length > 0) {
      const first = remaining[0];
      nextCoverUrl = first.url;
      if (!first.is_cover) {
        await client
          .from('seller_vehicle_images')
          .update({ is_cover: true })
          .eq('id', first.id)
          .eq('seller_id', sellerId);
      }
    }

    await syncVehicleCoverPhotoUrl(sellerId, vehicleId, nextCoverUrl);
    return { success: true, nextCoverUrl, error: null };
  } catch (err: unknown) {
    return {
      success: false,
      nextCoverUrl: null,
      error: err instanceof Error ? err.message : 'Errore eliminazione immagine',
    };
  }
}

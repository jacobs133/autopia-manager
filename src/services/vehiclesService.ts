import { getSupabaseClient } from './supabaseClient';
import { isSchemaMissingError } from './vehicleMediaService';
import { getRecommendedPartsCatalog, type RecommendedPartItem } from './recommendedPartsService';
import type {
  SellerVehicle,
  SellerVehicleInsert,
  SellerVehicleUpdate,
  CatalogVehicle,
  VehicleFilters,
  CatalogMakeInfo,
  CatalogBrowseFilters,
  CatalogCacheStats,
  ShopVehicleStatus,
  VehiclePartsSummary,
  DonorSchemaCapabilities,
} from '../types/vehicles';
import {
  extractVehicleMileage,
  mapShopStatusToVehicleStatus,
  normalizeShopVehicleStatus,
} from '../types/vehicles';
import type { InventoryItem } from '../types/inventory';

export interface FetchVehiclesParams {
  sellerId: string;
  filters: VehicleFilters;
  page: number;
  pageSize: number;
}

export interface FetchVehiclesResponse {
  data: SellerVehicle[];
  totalCount: number;
  error: string | null;
}

export interface VehicleMutationResult {
  data: SellerVehicle | null;
  conflictDetected?: boolean;
  latestRemoteVehicle?: SellerVehicle | null;
  schemaFallbackUsed?: boolean;
  error: string | null;
}

export interface UncataloguedChecklistGroup {
  categoryId: string;
  categoryName: string;
  remainingItems: RecommendedPartItem[];
  alreadyExtractedCount: number;
}

let cachedSchemaCaps: { data: DonorSchemaCapabilities; ts: number } | null = null;
const SCHEMA_CACHE_TTL_MS = 5 * 60 * 1000;

export function resetDonorSchemaCapabilitiesCache(): void {
  cachedSchemaCaps = null;
}

/**
 * Genera un codice interno univoco per il veicolo fisico (es. VD-2026-8A3F12),
 * sempre distinto da `catalog_vehicle_id`.
 */
export function generateInternalVehicleCode(seedDate = new Date()): string {
  const year = seedDate.getFullYear();
  const hex =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()
      : Math.random().toString(16).slice(2, 8).toUpperCase().padEnd(6, '0');
  return `VD-${year}-${hex}`;
}

/**
 * Genera una descrizione pubblica sicura per Autopia Shop escludendo targa, VIN e dati riservati.
 */
export function generatePublicVehicleDescription(
  vehicle: Partial<SellerVehicle>
): string {
  const parts: string[] = [];
  const headline = [vehicle.make, vehicle.model, vehicle.version]
    .filter((v) => Boolean(v && v.trim()))
    .join(' ');

  if (headline) {
    parts.push(
      `Veicolo completo in demolizione: ${headline}${vehicle.year ? ` (Anno ${vehicle.year})` : ''}.`
    );
  }

  const techSpecs: string[] = [];
  if (vehicle.engine) techSpecs.push(`Motorizzazione: ${vehicle.engine}`);
  if (vehicle.displacement) techSpecs.push(`Cilindrata: ${vehicle.displacement}`);
  if (vehicle.fuel_type) techSpecs.push(`Alimentazione: ${vehicle.fuel_type}`);
  if (vehicle.power) techSpecs.push(`Potenza: ${vehicle.power}`);
  if (vehicle.transmission) techSpecs.push(`Cambio: ${vehicle.transmission}`);
  if (vehicle.body_style) techSpecs.push(`Carrozzeria: ${vehicle.body_style}`);
  if (vehicle.color) techSpecs.push(`Colore: ${vehicle.color}`);
  const km = extractVehicleMileage(vehicle);
  if (km !== null) techSpecs.push(`Chilometraggio rilevato: ${km.toLocaleString('it-IT')} km`);

  if (techSpecs.length > 0) {
    parts.push(`Specifiche tecniche: ${techSpecs.join(' · ')}.`);
  }

  parts.push(
    'Il veicolo è disponibile presso il nostro centro per la verifica di disponibilità dei singoli componenti su richiesta. Contattaci indicando il ricambio necessario per verificarne integrità, compatibilità e quotazione.'
  );

  return parts.join('\n\n');
}

/**
 * Verifica quali estensioni di schema della migrazione veicoli in demolizione sono attive su Supabase.
 */
export async function checkDonorSchemaCapabilities(
  forceRefresh = false
): Promise<DonorSchemaCapabilities> {
  if (!forceRefresh && cachedSchemaCaps && Date.now() - cachedSchemaCaps.ts < SCHEMA_CACHE_TTL_MS) {
    return cachedSchemaCaps.data;
  }

  const client = getSupabaseClient();
  const fallback: DonorSchemaCapabilities = {
    extendedColumnsAvailable: false,
    imagesTableAvailable: false,
    inquiriesTableAvailable: false,
    checkedAt: new Date().toISOString(),
  };

  if (!client) return fallback;

  try {
    const [colsRes, imgsRes, reqsRes] = await Promise.all([
      client
        .from('seller_vehicles')
        .select('shop_status, internal_code, public_description')
        .limit(1),
      client.from('seller_vehicle_images').select('id, is_primary').limit(1),
      client.from('vehicle_part_inquiries').select('id').limit(1),
    ]);

    const caps: DonorSchemaCapabilities = {
      extendedColumnsAvailable: !colsRes.error || !isSchemaMissingError(colsRes.error),
      imagesTableAvailable: !imgsRes.error || !isSchemaMissingError(imgsRes.error),
      inquiriesTableAvailable: !reqsRes.error || !isSchemaMissingError(reqsRes.error),
      checkedAt: new Date().toISOString(),
    };

    cachedSchemaCaps = { data: caps, ts: Date.now() };
    return caps;
  } catch {
    return fallback;
  }
}

/**
 * Recupera l'elenco paginato dei veicoli demoliti per il sellerId autenticato.
 * Supporta filtri su stato piazzale, stato pubblicazione Autopia Shop, ricerca estesa e retrocompatibilità.
 */
export async function fetchSellerVehicles(params: FetchVehiclesParams): Promise<FetchVehiclesResponse> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: [], totalCount: 0, error: 'Client Supabase non inizializzato' };
  }

  try {
    const caps = await checkDonorSchemaCapabilities();
    const { sellerId, filters, page, pageSize } = params;
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    let query = client
      .from('seller_vehicles')
      .select('*', { count: 'exact' })
      .eq('seller_id', sellerId);

    if (filters.search && filters.search.trim()) {
      const term = filters.search.trim().replace(/[%*,\\]/g, '');
      if (term) {
        const orFields = [
          `make.ilike.%${term}%`,
          `model.ilike.%${term}%`,
          `plate.ilike.%${term}%`,
          `vin.ilike.%${term}%`,
          `version.ilike.%${term}%`,
        ];
        if (caps.extendedColumnsAvailable) {
          orFields.push(`internal_code.ilike.%${term}%`);
        }
        query = query.or(orFields.join(','));
      }
    }

    if (filters.status && filters.status !== 'all') {
      query = query.eq('status', filters.status);
    }

    if (filters.shopStatus && filters.shopStatus !== 'all') {
      if (caps.extendedColumnsAvailable) {
        if (filters.shopStatus === 'published') {
          query = query.or('shop_status.eq.published,status.eq.pubblicato');
        } else if (filters.shopStatus === 'unavailable') {
          query = query.or('shop_status.eq.unavailable,status.eq.temporaneamente_non_disponibile');
        } else if (filters.shopStatus === 'archived') {
          query = query.or('shop_status.eq.archived,status.in.(archiviato,esaurito)');
        } else {
          query = query.eq('shop_status', 'draft');
        }
      } else {
        if (filters.shopStatus === 'published') {
          query = query.eq('status', 'pubblicato');
        } else if (filters.shopStatus === 'unavailable') {
          query = query.eq('status', 'temporaneamente_non_disponibile');
        } else if (filters.shopStatus === 'archived') {
          query = query.in('status', ['archiviato', 'esaurito']);
        } else {
          query = query.in('status', ['in_lavorazione', 'smontato']);
        }
      }
    }

    if (filters.year) {
      query = query.eq('year', filters.year);
    }

    if (filters.fuelType && filters.fuelType !== 'all') {
      query = query.eq('fuel_type', filters.fuelType);
    }

    query = query
      .order('arrival_date', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .range(from, to);

    const { data, count, error } = await query;

    if (error) {
      return {
        data: [],
        totalCount: 0,
        error: `Errore caricamento veicoli: ${error.message}`,
      };
    }

    return {
      data: data || [],
      totalCount: count || 0,
      error: null,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Eccezione imprevista durante il caricamento dei veicoli';
    return {
      data: [],
      totalCount: 0,
      error: msg,
    };
  }
}

function stripBridgeOnlyFields<T extends Record<string, unknown>>(obj: T): T {
  const clone: Record<string, unknown> = { ...obj };
  delete clone.internal_code;
  delete clone.public_description;
  delete clone.shop_status;
  delete clone.archived_at;
  delete clone.sync_source;
  return clone as T;
}

function stripExtendedFieldsForLegacySchema<T extends Record<string, unknown>>(obj: T): T {
  const clone = stripBridgeOnlyFields(obj) as Record<string, unknown>;
  delete clone.displacement;
  delete clone.mileage;
  delete clone.color;
  delete clone.description;
  delete clone.published_at;
  delete clone.version_num;
  return clone as T;
}

function resolveSynchronizedVehicleStatus(
  shopStatus: ShopVehicleStatus,
  requestedStatus?: string | null
): string {
  if (shopStatus === 'published') return 'pubblicato';
  if (shopStatus === 'unavailable') return 'temporaneamente_non_disponibile';
  if (shopStatus === 'archived') {
    return requestedStatus === 'esaurito' ? 'esaurito' : 'archiviato';
  }
  const clean = requestedStatus?.trim();
  if (
    !clean ||
    clean === 'pubblicato' ||
    clean === 'temporaneamente_non_disponibile' ||
    clean === 'archiviato'
  ) {
    return 'in_lavorazione';
  }
  return clean;
}

/**
 * Registra un nuovo veicolo completo in demolizione associato al sellerId autenticato.
 * Non rende obbligatori i dati che possono non essere noti (versione, targa, VIN, km, catalogo).
 */
export async function createSellerVehicle(
  sellerId: string,
  vehicle: Omit<SellerVehicleInsert, 'seller_id' | 'id' | 'created_at' | 'updated_at'>
): Promise<VehicleMutationResult> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: null, error: 'Client Supabase non disponibile' };
  }

  if (!vehicle.make || !vehicle.make.trim()) {
    return { data: null, error: 'La marca del veicolo è obbligatoria' };
  }
  if (!vehicle.model || !vehicle.model.trim()) {
    return { data: null, error: 'Il modello del veicolo è obbligatorio' };
  }

  try {
    const nowIso = new Date().toISOString();
    const shopStatus = normalizeShopVehicleStatus(vehicle.shop_status, vehicle.status);
    const resolvedStatus = resolveSynchronizedVehicleStatus(shopStatus, vehicle.status);
    const publicDesc =
      (vehicle.public_description ?? vehicle.description)?.trim() || null;
    const parsedMileage =
      vehicle.mileage !== undefined && vehicle.mileage !== null && !Number.isNaN(Number(vehicle.mileage))
        ? Math.max(0, Math.round(Number(vehicle.mileage)))
        : null;

    const payload: SellerVehicleInsert = {
      seller_id: sellerId,
      internal_code: vehicle.internal_code?.trim() || generateInternalVehicleCode(),
      make: vehicle.make.trim(),
      model: vehicle.model.trim(),
      version: vehicle.version?.trim() || null,
      generation: vehicle.generation?.trim() || null,
      year: vehicle.year ? Number(vehicle.year) : null,
      plate: vehicle.plate ? vehicle.plate.trim().toUpperCase() : null,
      vin: vehicle.vin ? vehicle.vin.trim().toUpperCase() : null,
      arrival_date: vehicle.arrival_date || nowIso.split('T')[0],
      location: vehicle.location?.trim() || null,
      status: resolvedStatus,
      engine: vehicle.engine?.trim() || null,
      displacement: vehicle.displacement?.trim() || null,
      power: vehicle.power?.trim() || null,
      fuel_type: vehicle.fuel_type?.trim() || null,
      transmission: vehicle.transmission?.trim() || null,
      body_style: vehicle.body_style?.trim() || null,
      mileage: parsedMileage,
      color: vehicle.color?.trim() || null,
      notes: vehicle.notes?.trim() || null,
      description: publicDesc,
      public_description: publicDesc,
      photo_url: vehicle.photo_url?.trim() || null,
      catalog_vehicle_id: vehicle.catalog_vehicle_id || null,
      shop_status: shopStatus,
      published_at: shopStatus === 'published' ? nowIso : null,
      archived_at: shopStatus === 'archived' ? nowIso : null,
      sync_source: 'manager',
    };

    const { data, error } = await client
      .from('seller_vehicles')
      .insert(payload)
      .select('*')
      .single();

    if (error) {
      if (isSchemaMissingError(error)) {
        // Stage 1: compatibile con schema Shop (`20261203100000`) senza ancora le colonne ponte di `donor_vehicles_migration.sql`
        const shopOnlyPayload = stripBridgeOnlyFields(payload);
        const { data: shopData, error: shopErr } = await client
          .from('seller_vehicles')
          .insert(shopOnlyPayload)
          .select('*')
          .single();

        if (!shopErr && shopData) {
          resetDonorSchemaCapabilitiesCache();
          return { data: shopData, schemaFallbackUsed: true, error: null };
        }

        if (shopErr && !isSchemaMissingError(shopErr)) {
          return { data: null, error: `Errore salvataggio veicolo: ${shopErr.message}` };
        }

        // Stage 2: fallback DB base pre-migrazione
        const legacyPayload = stripExtendedFieldsForLegacySchema(payload);
        if (parsedMileage !== null) {
          const kmTag = `[Km: ${parsedMileage.toLocaleString('it-IT')} km]`;
          legacyPayload.notes = legacyPayload.notes ? `${kmTag} ${legacyPayload.notes}` : kmTag;
        }
        const { data: legacyData, error: legacyErr } = await client
          .from('seller_vehicles')
          .insert(legacyPayload)
          .select('*')
          .single();

        if (legacyErr) {
          return { data: null, error: `Errore salvataggio veicolo: ${legacyErr.message}` };
        }
        resetDonorSchemaCapabilitiesCache();
        return { data: legacyData, schemaFallbackUsed: true, error: null };
      }
      return { data: null, error: `Errore salvataggio veicolo: ${error.message}` };
    }

    return { data, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Eccezione durante la creazione del veicolo';
    return { data: null, error: msg };
  }
}

/**
 * Aggiorna i dati di un veicolo demolito verificando proprietà e prevenendo sovrascritture
 * concorrenti tramite `expectedUpdatedAt` / `expectedVersion` (sincronizzazione bidirezionale Shop <-> Manager).
 */
export async function updateSellerVehicle(
  sellerId: string,
  vehicleId: string,
  updates: Partial<SellerVehicleUpdate>,
  options?: { expectedUpdatedAt?: string | null; expectedVersion?: number | null; forceOverwrite?: boolean }
): Promise<VehicleMutationResult> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: null, error: 'Client Supabase non disponibile' };
  }

  if (updates.make !== undefined && !updates.make?.trim()) {
    return { data: null, error: 'La marca del veicolo non può essere vuota' };
  }
  if (updates.model !== undefined && !updates.model?.trim()) {
    return { data: null, error: 'Il modello del veicolo non può essere vuoto' };
  }

  try {
    let remoteVersion: number | undefined;

    if ((options?.expectedUpdatedAt || typeof options?.expectedVersion === 'number') && !options?.forceOverwrite) {
      const { data: currentRemote } = await client
        .from('seller_vehicles')
        .select('*')
        .eq('id', vehicleId)
        .eq('seller_id', sellerId)
        .maybeSingle();

      if (currentRemote) {
        remoteVersion = currentRemote.version_num;
        const updatedAtMismatch = Boolean(
          options.expectedUpdatedAt &&
            currentRemote.updated_at &&
            new Date(currentRemote.updated_at).getTime() !==
              new Date(options.expectedUpdatedAt).getTime()
        );
        const versionMismatch = Boolean(
          typeof options.expectedVersion === 'number' &&
            typeof currentRemote.version_num === 'number' &&
            currentRemote.version_num !== options.expectedVersion
        );

        if (updatedAtMismatch || versionMismatch) {
          return {
            data: null,
            conflictDetected: true,
            latestRemoteVehicle: currentRemote,
            error:
              'Questo veicolo è stato aggiornato nel frattempo (da Autopia Shop o da un altro operatore). Ricarica i dati aggiornati o conferma la sovrascrittura.',
          };
        }
      }
    }

    const nowIso = new Date().toISOString();
    const payload: Partial<SellerVehicleUpdate> = {
      ...updates,
      updated_at: nowIso,
      sync_source: 'manager',
    };

    if (payload.plate !== undefined) {
      payload.plate = payload.plate ? payload.plate.trim().toUpperCase() : null;
    }
    if (payload.vin !== undefined) {
      payload.vin = payload.vin ? payload.vin.trim().toUpperCase() : null;
    }
    if (payload.make) payload.make = payload.make.trim();
    if (payload.model) payload.model = payload.model.trim();
    if (payload.internal_code !== undefined) {
      payload.internal_code = payload.internal_code?.trim() || null;
    }
    if (payload.public_description !== undefined && payload.description === undefined) {
      payload.description = payload.public_description?.trim() || null;
    } else if (payload.description !== undefined && payload.public_description === undefined) {
      payload.public_description = payload.description?.trim() || null;
    }

    if (payload.shop_status !== undefined) {
      const normalized = normalizeShopVehicleStatus(payload.shop_status, payload.status);
      payload.shop_status = normalized;
      payload.status = resolveSynchronizedVehicleStatus(normalized, payload.status);
      if (normalized === 'published' && !payload.published_at) {
        payload.published_at = nowIso;
      }
      if (normalized === 'archived') {
        payload.archived_at = nowIso;
      } else {
        payload.archived_at = null;
      }
    } else if (payload.status !== undefined) {
      payload.shop_status = normalizeShopVehicleStatus(undefined, payload.status);
    }

    if (typeof remoteVersion === 'number') {
      payload.version_num = remoteVersion + 1;
    }

    delete (payload as Record<string, unknown>).seller_id;
    delete (payload as Record<string, unknown>).id;

    const { data, error } = await client
      .from('seller_vehicles')
      .update(payload)
      .eq('id', vehicleId)
      .eq('seller_id', sellerId)
      .select('*')
      .single();

    if (error) {
      if (isSchemaMissingError(error)) {
        // Stage 1: schema Shop senza colonne ponte Manager
        const shopOnlyPayload = stripBridgeOnlyFields(payload);
        const { data: shopData, error: shopErr } = await client
          .from('seller_vehicles')
          .update(shopOnlyPayload)
          .eq('id', vehicleId)
          .eq('seller_id', sellerId)
          .select('*')
          .single();

        if (!shopErr && shopData) {
          resetDonorSchemaCapabilitiesCache();
          return { data: shopData, schemaFallbackUsed: true, error: null };
        }

        if (shopErr && !isSchemaMissingError(shopErr)) {
          return { data: null, error: `Errore modifica veicolo: ${shopErr.message}` };
        }

        // Stage 2: schema minimo
        const legacyPayload = stripExtendedFieldsForLegacySchema(payload);
        const { data: legacyData, error: legacyErr } = await client
          .from('seller_vehicles')
          .update(legacyPayload)
          .eq('id', vehicleId)
          .eq('seller_id', sellerId)
          .select('*')
          .single();

        if (legacyErr) {
          return { data: null, error: `Errore modifica veicolo: ${legacyErr.message}` };
        }
        resetDonorSchemaCapabilitiesCache();
        return { data: legacyData, schemaFallbackUsed: true, error: null };
      }
      return { data: null, error: `Errore modifica veicolo: ${error.message}` };
    }

    return { data, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Eccezione durante l'aggiornamento del veicolo";
    return { data: null, error: msg };
  }
}

/**
 * Aggiorna lo stato di pubblicazione del veicolo su Autopia Shop
 * ('draft' | 'published' | 'unavailable' | 'archived') sincronizzato con `status` Shop
 * (`in_lavorazione` | `pubblicato` | `temporaneamente_non_disponibile` | `archiviato`) e lock ottimistico.
 */
export async function updateVehicleShopPublicationStatus(params: {
  sellerId: string;
  vehicleId: string;
  nextShopStatus: ShopVehicleStatus;
  expectedUpdatedAt?: string | null;
  expectedVersion?: number | null;
  forceOverwrite?: boolean;
}): Promise<VehicleMutationResult> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: null, error: 'Client Supabase non disponibile' };
  }

  try {
    if (!params.forceOverwrite) {
      // 1. Tentativo tramite RPC ponte `sync_seller_vehicle_shop_status`
      const { data: rpcRes, error: rpcErr } = await client.rpc(
        'sync_seller_vehicle_shop_status',
        {
          p_vehicle_id: params.vehicleId,
          p_seller_id: params.sellerId,
          p_shop_status: params.nextShopStatus,
          p_expected_updated_at: params.expectedUpdatedAt || null,
          p_source: 'manager',
        }
      );

      if (!rpcErr && rpcRes && typeof rpcRes === 'object') {
        const resObj = rpcRes as Record<string, unknown>;
        if (resObj.ok === false && resObj.code === 'CONFLICT') {
          const { data: remoteRow } = await client
            .from('seller_vehicles')
            .select('*')
            .eq('id', params.vehicleId)
            .eq('seller_id', params.sellerId)
            .maybeSingle();

          return {
            data: null,
            conflictDetected: true,
            latestRemoteVehicle: remoteRow || null,
            error:
              String(resObj.message || '') ||
              'Conflitto rilevato: il veicolo è stato modificato nel frattempo.',
          };
        }

        if (resObj.ok === true) {
          const { data: updatedRow } = await client
            .from('seller_vehicles')
            .select('*')
            .eq('id', params.vehicleId)
            .eq('seller_id', params.sellerId)
            .single();
          return { data: updatedRow || null, error: null };
        }
      }

      // 2. Se la RPC ponte non è ancora installata, prova la RPC nativa Shop `change_seller_vehicle_status`
      if (rpcErr && isSchemaMissingError(rpcErr)) {
        const mappedShopStatus = mapShopStatusToVehicleStatus(params.nextShopStatus);
        const { data: shopRpcRes, error: shopRpcErr } = await client.rpc(
          'change_seller_vehicle_status',
          {
            _vehicle_id: params.vehicleId,
            _new_status: mappedShopStatus,
            _expected_version: params.expectedVersion ?? null,
          }
        );

        if (
          shopRpcErr &&
          shopRpcErr.message &&
          (shopRpcErr.message.includes('CONFLITTO') || shopRpcErr.message.toLowerCase().includes('conflict'))
        ) {
          const { data: remoteRow } = await client
            .from('seller_vehicles')
            .select('*')
            .eq('id', params.vehicleId)
            .eq('seller_id', params.sellerId)
            .maybeSingle();
          return {
            data: null,
            conflictDetected: true,
            latestRemoteVehicle: remoteRow || null,
            error: 'Conflitto rilevato: il veicolo è stato modificato da Autopia Shop.',
          };
        }

        if (!shopRpcErr && shopRpcRes !== undefined) {
          const { data: updatedRow } = await client
            .from('seller_vehicles')
            .select('*')
            .eq('id', params.vehicleId)
            .eq('seller_id', params.sellerId)
            .single();
          if (updatedRow) return { data: updatedRow, error: null };
        }
      }
    }

    // 3. Fallback diretto con sincronizzazione di entrambi i campi `shop_status` e `status`
    return updateSellerVehicle(
      params.sellerId,
      params.vehicleId,
      {
        shop_status: params.nextShopStatus,
        status: mapShopStatusToVehicleStatus(params.nextShopStatus),
      },
      {
        expectedUpdatedAt: params.expectedUpdatedAt,
        expectedVersion: params.expectedVersion,
        forceOverwrite: params.forceOverwrite,
      }
    );
  } catch (err: unknown) {
    return {
      data: null,
      error: err instanceof Error ? err.message : 'Errore cambio stato pubblicazione Shop',
    };
  }
}

/**
 * Verifica se un veicolo ha ricambi associati nella tabella inventories.
 */
export async function checkVehicleLinkedParts(
  vehicleId: string
): Promise<{ hasLinkedParts: boolean; count: number; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { hasLinkedParts: false, count: 0, error: 'Client Supabase non disponibile' };
  }

  try {
    const { count, error } = await client
      .from('inventories')
      .select('id', { count: 'exact', head: true })
      .eq('seller_vehicle_id', vehicleId);

    if (error) {
      return { hasLinkedParts: false, count: 0, error: error.message };
    }

    return {
      hasLinkedParts: (count || 0) > 0,
      count: count || 0,
      error: null,
    };
  } catch (err: unknown) {
    return {
      hasLinkedParts: false,
      count: 0,
      error: err instanceof Error ? err.message : 'Errore durante la verifica dei ricambi collegati',
    };
  }
}

/**
 * Recupera il riepilogo completo dei ricambi collegati a un veicolo fisico:
 * già estratti, pubblicati online, venduti, riservati e bozze.
 */
export async function fetchVehiclePartsSummary(
  sellerId: string,
  vehicleId: string
): Promise<{ data: VehiclePartsSummary; error: string | null }> {
  const empty: VehiclePartsSummary = {
    totalExtracted: 0,
    publishedOnline: 0,
    soldCount: 0,
    reservedCount: 0,
    draftCount: 0,
    items: [],
  };

  const client = getSupabaseClient();
  if (!client) {
    return { data: empty, error: 'Client Supabase non disponibile' };
  }

  try {
    const { data, error } = await client
      .from('inventories')
      .select('*')
      .eq('seller_id', sellerId)
      .eq('seller_vehicle_id', vehicleId)
      .order('updated_at', { ascending: false })
      .limit(500);

    if (error) {
      return { data: empty, error: error.message };
    }

    const items: InventoryItem[] = data || [];
    let publishedOnline = 0;
    let soldCount = 0;
    let reservedCount = 0;
    let draftCount = 0;

    for (const it of items) {
      if (it.status === 'available' && Number(it.quantity) > 0) publishedOnline += 1;
      else if (it.status === 'inactive') draftCount += 1;
      if (it.status === 'sold' || Number(it.sold_quantity) > 0) soldCount += 1;
      if (it.status === 'reserved' || Number(it.reserved_quantity) > 0) reservedCount += 1;
    }

    return {
      data: {
        totalExtracted: items.length,
        publishedOnline,
        soldCount,
        reservedCount,
        draftCount,
        items,
      },
      error: null,
    };
  } catch (err: unknown) {
    return {
      data: empty,
      error: err instanceof Error ? err.message : 'Errore lettura ricambi del veicolo',
    };
  }
}

/**
 * Calcola i componenti di riferimento ancora non catalogati per il veicolo
 * esclusivamente come promemoria interno (NON crea record né dichiara disponibilità ai clienti).
 */
export function computeUncataloguedChecklist(
  extractedItems: InventoryItem[]
): UncataloguedChecklistGroup[] {
  const catalog = getRecommendedPartsCatalog();
  const normalizedExtractedTitles = extractedItems.map((it) => it.title.trim().toLowerCase());

  return catalog
    .map((group) => {
      const remainingItems: RecommendedPartItem[] = [];
      let alreadyExtractedCount = 0;

      for (const candidate of group.items) {
        const needle = candidate.name.trim().toLowerCase();
        const isMatched = normalizedExtractedTitles.some(
          (title) => title === needle || title.includes(needle) || needle.includes(title)
        );
        if (isMatched) {
          alreadyExtractedCount += 1;
        } else {
          remainingItems.push(candidate);
        }
      }

      return {
        categoryId: group.id,
        categoryName: group.categoryName,
        remainingItems,
        alreadyExtractedCount,
      };
    })
    .filter((grp) => grp.remainingItems.length > 0 || grp.alreadyExtractedCount > 0);
}

/**
 * Eliminazione sicura di un veicolo:
 * 1. Verifica preventiva se esistono ricambi collegati in inventories.
 * 2. Se presenti, blocca l'operazione spiegando il motivo.
 * 3. Se nessun ricambio è collegato, esegue l'eliminazione verificando seller_id.
 */
export async function deleteSellerVehicle(
  sellerId: string,
  vehicleId: string
): Promise<{ success: boolean; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { success: false, error: 'Client Supabase non disponibile' };
  }

  try {
    const { hasLinkedParts, count, error: checkError } = await checkVehicleLinkedParts(vehicleId);
    if (checkError) {
      return {
        success: false,
        error: `Impossibile verificare l'integrità del catalogo: ${checkError}`,
      };
    }

    if (hasLinkedParts) {
      return {
        success: false,
        error: `Impossibile eliminare questo veicolo: risultano collegati ${count} ricambi a magazzino. Per tutelare i dati di vendita, dissocia o elimina prima i ricambi collegati (puoi comunque archiviarlo dallo stato Shop).`,
      };
    }

    const { error: deleteError } = await client
      .from('seller_vehicles')
      .delete()
      .eq('id', vehicleId)
      .eq('seller_id', sellerId);

    if (deleteError) {
      return {
        success: false,
        error: `Errore eliminazione veicolo: ${deleteError.message}`,
      };
    }

    return { success: true, error: null };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Eccezione imprevista durante l'eliminazione del veicolo",
    };
  }
}

/**
 * ============================================================================
 * METODI CATALOGO CENTRALE AUTOPIA (public.vehicles)
 * ============================================================================
 * Gestisce l'accesso alla banca dati centralizzata di 11.346 veicoli ufficiali.
 * Risolve i problemi di troncamento (limit 1000/200 di PostgREST),
 * garantisce paginazione completa, deduplicazione canonica e caching in-memory.
 */

// Cache interna in-memory con TTL di 10 minuti per evitare chiamate ripetute
const CACHE_TTL_MS = 10 * 60 * 1000;

interface CatalogCacheData {
  totalCount: number | null;
  totalCountTimestamp: number;
  makes: string[] | null;
  makeDetails: CatalogMakeInfo[] | null;
  makesTimestamp: number;
  modelsByMake: Map<string, { models: string[]; timestamp: number }>;
  generationsByModel: Map<string, { generations: string[]; timestamp: number }>;
  variantsCache: Map<string, { variants: CatalogVehicle[]; timestamp: number }>;
  lastFetched: string | null;
}

const catalogCache: CatalogCacheData = {
  totalCount: null,
  totalCountTimestamp: 0,
  makes: null,
  makeDetails: null,
  makesTimestamp: 0,
  modelsByMake: new Map(),
  generationsByModel: new Map(),
  variantsCache: new Map(),
  lastFetched: null,
};

/**
 * Mappatura canonica delle marche per gestire discrepanze di maiuscole o caratteri
 * (es. 'mazda' -> 'Mazda', 'Skoda' -> 'Škoda', 'Mini' -> 'MINI', 'DR' <-> 'DR Automobiles').
 */
const CANONICAL_MAKE_MAP: Record<string, string> = {
  mazda: 'Mazda',
  mini: 'MINI',
  skoda: 'Škoda',
  dr: 'DR Automobiles',
  'dr automobiles': 'DR Automobiles',
};

function getCanonicalMakeName(rawMake: string): string {
  const trimmed = rawMake.trim();
  const lower = trimmed.toLowerCase();
  return CANONICAL_MAKE_MAP[lower] || trimmed;
}

/**
 * Restituisce i valori grezzi presenti nel database per una data marca canonica.
 */
function getRawMakeValues(canonicalMake: string): string[] {
  const match = catalogCache.makeDetails?.find(
    (d) => d.name.toLowerCase() === canonicalMake.toLowerCase()
  );
  if (match && match.rawValues.length > 0) {
    return match.rawValues;
  }
  const lower = canonicalMake.toLowerCase();
  if (lower === 'mazda') return ['Mazda', 'mazda'];
  if (lower === 'mini') return ['MINI', 'Mini'];
  if (lower === 'škoda' || lower === 'skoda') return ['Škoda', 'Skoda'];
  if (lower === 'dr' || lower === 'dr automobiles') return ['DR', 'DR Automobiles'];
  return [canonicalMake];
}

/**
 * Svuota la cache locale in memoria del catalogo veicoli.
 */
export function clearCatalogCache(): void {
  catalogCache.totalCount = null;
  catalogCache.totalCountTimestamp = 0;
  catalogCache.makes = null;
  catalogCache.makeDetails = null;
  catalogCache.makesTimestamp = 0;
  catalogCache.modelsByMake.clear();
  catalogCache.generationsByModel.clear();
  catalogCache.variantsCache.clear();
  catalogCache.lastFetched = null;
}

/**
 * Restituisce statistiche sullo stato della cache del catalogo.
 */
export function getCatalogCacheStats(): CatalogCacheStats {
  return {
    totalVehicles: catalogCache.totalCount || 0,
    totalMakes: catalogCache.makes?.length || 0,
    isCached: Boolean(catalogCache.makes && catalogCache.makes.length > 0),
    lastFetched: catalogCache.lastFetched,
  };
}

/**
 * Recupera il conteggio esatto in tempo reale dei veicoli nella tabella public.vehicles.
 */
export async function fetchCatalogTotalCount(
  forceRefresh = false
): Promise<{ count: number; error: string | null }> {
  const now = Date.now();
  if (!forceRefresh && catalogCache.totalCount !== null && now - catalogCache.totalCountTimestamp < CACHE_TTL_MS) {
    return { count: catalogCache.totalCount, error: null };
  }

  const client = getSupabaseClient();
  if (!client) {
    return { count: catalogCache.totalCount || 0, error: 'Client Supabase non inizializzato' };
  }

  try {
    const { count, error } = await client
      .from('vehicles')
      .select('*', { count: 'exact', head: true });

    if (error) {
      return {
        count: catalogCache.totalCount || 0,
        error: `Errore lettura conteggio catalogo: ${error.message}`,
      };
    }

    const total = count || 0;
    catalogCache.totalCount = total;
    catalogCache.totalCountTimestamp = now;
    return { count: total, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Eccezione lettura conteggio catalogo';
    return { count: catalogCache.totalCount || 0, error: msg };
  }
}

/**
 * Recupera l'elenco completo di TUTTE le marche disponibili nel catalogo centrale.
 * Risolve il limite delle 1000 righe di PostgREST paginando l'intera tabella in parallelo,
 * deduplicando le marche in modo canonico (gestendo casi come Mazda/mazda e Škoda/Skoda).
 */
export async function fetchCatalogMakes(options?: {
  search?: string;
  forceRefresh?: boolean;
}): Promise<{ data: string[]; details: CatalogMakeInfo[]; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: [], details: [], error: 'Client Supabase non inizializzato' };
  }

  const now = Date.now();
  const isCacheValid =
    !options?.forceRefresh &&
    catalogCache.makes !== null &&
    catalogCache.makeDetails !== null &&
    now - catalogCache.makesTimestamp < CACHE_TTL_MS;

  if (isCacheValid && catalogCache.makes && catalogCache.makeDetails) {
    let result = catalogCache.makes;
    if (options?.search && options.search.trim()) {
      const q = options.search.trim().toLowerCase();
      result = result.filter((m) => m.toLowerCase().includes(q));
    }
    return { data: result, details: catalogCache.makeDetails, error: null };
  }

  try {
    // 1. Determina il numero totale di record presenti nella tabella
    const { count: totalVehiclesCount, error: countErr } = await client
      .from('vehicles')
      .select('*', { count: 'exact', head: true });

    if (countErr) {
      return {
        data: [],
        details: [],
        error: `Errore verifica catalogo veicoli: ${countErr.message}`,
      };
    }

    const totalCount = totalVehiclesCount || 0;
    catalogCache.totalCount = totalCount;
    catalogCache.totalCountTimestamp = now;

    // 2. Scarica in parallelo tutti i batch di righe (batch da 1000 righe)
    const batchSize = 1000;
    const numBatches = Math.max(1, Math.ceil(totalCount / batchSize));

    const promises = [];
    for (let i = 0; i < numBatches; i++) {
      const from = i * batchSize;
      const to = from + batchSize - 1;
      promises.push(
        client
          .from('vehicles')
          .select('make')
          .range(from, to)
      );
    }

    const responses = await Promise.all(promises);

    // 3. Raggruppa e deduplica canonicamente
    const canonicalMap = new Map<string, { count: number; rawSet: Set<string> }>();

    for (const res of responses) {
      if (res.error) {
        throw new Error(res.error.message);
      }
      if (res.data) {
        for (const row of res.data) {
          const raw = row.make?.trim();
          if (!raw) continue;
          const canonical = getCanonicalMakeName(raw);
          if (!canonicalMap.has(canonical)) {
            canonicalMap.set(canonical, { count: 0, rawSet: new Set() });
          }
          const entry = canonicalMap.get(canonical)!;
          entry.count++;
          entry.rawSet.add(raw);
        }
      }
    }

    const details: CatalogMakeInfo[] = [];
    for (const [canonical, entry] of canonicalMap.entries()) {
      details.push({
        name: canonical,
        count: entry.count,
        rawValues: Array.from(entry.rawSet),
      });
    }

    // Ordinamento alfabetico italiano
    details.sort((a, b) => a.name.localeCompare(b.name, 'it', { sensitivity: 'base' }));
    const makesList = details.map((d) => d.name);

    // Aggiorna cache
    catalogCache.makes = makesList;
    catalogCache.makeDetails = details;
    catalogCache.makesTimestamp = now;
    catalogCache.lastFetched = new Date().toISOString();

    let filtered = makesList;
    if (options?.search && options.search.trim()) {
      const q = options.search.trim().toLowerCase();
      filtered = filtered.filter((m) => m.toLowerCase().includes(q));
    }

    return { data: filtered, details, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Eccezione imprevista caricamento marche catalogo';
    return { data: [], details: [], error: message };
  }
}

/**
 * Recupera TUTTI i modelli distinti appartenenti a una marca specifica dal catalogo centrale.
 * Paginazione completa per marche con più di 1000 varianti (es. Fiat con 1.445 veicoli e VW con 1.078).
 */
export async function fetchCatalogModels(
  make: string,
  options?: {
    search?: string;
    forceRefresh?: boolean;
  }
): Promise<{ data: string[]; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: [], error: 'Client Supabase non inizializzato' };
  }

  const cleanMake = make?.trim();
  if (!cleanMake) {
    return { data: [], error: null };
  }

  const canonical = getCanonicalMakeName(cleanMake);
  const cacheKey = canonical.toLowerCase();
  const now = Date.now();

  const cached = catalogCache.modelsByMake.get(cacheKey);
  if (!options?.forceRefresh && cached && now - cached.timestamp < CACHE_TTL_MS) {
    let result = cached.models;
    if (options?.search && options.search.trim()) {
      const q = options.search.trim().toLowerCase();
      result = result.filter((m) => m.toLowerCase().includes(q));
    }
    return { data: result, error: null };
  }

  try {
    const rawValues = getRawMakeValues(canonical);

    // 1. Verifica conteggio totale varianti per questa marca
    let countQuery = client
      .from('vehicles')
      .select('*', { count: 'exact', head: true });

    if (rawValues.length === 1) {
      countQuery = countQuery.ilike('make', rawValues[0]);
    } else {
      countQuery = countQuery.in('make', rawValues);
    }

    const { count: makeTotal, error: countErr } = await countQuery;
    if (countErr) {
      return { data: [], error: `Errore verifica modelli per ${make}: ${countErr.message}` };
    }

    const totalForMake = makeTotal || 0;
    const batchSize = 1000;
    const numBatches = Math.max(1, Math.ceil(totalForMake / batchSize));

    // 2. Recupero di tutti i record della marca tramite paginazione
    const promises = [];
    for (let i = 0; i < numBatches; i++) {
      const from = i * batchSize;
      const to = from + batchSize - 1;

      let req = client
        .from('vehicles')
        .select('model')
        .range(from, to);

      if (rawValues.length === 1) {
        req = req.ilike('make', rawValues[0]);
      } else {
        req = req.in('make', rawValues);
      }

      promises.push(req);
    }

    const responses = await Promise.all(promises);

    const modelsSet = new Set<string>();
    for (const res of responses) {
      if (res.error) throw new Error(res.error.message);
      if (res.data) {
        for (const row of res.data) {
          const mod = row.model?.trim();
          if (mod) modelsSet.add(mod);
        }
      }
    }

    const uniqueModels = Array.from(modelsSet).sort((a, b) =>
      a.localeCompare(b, 'it', { sensitivity: 'base' })
    );

    catalogCache.modelsByMake.set(cacheKey, {
      models: uniqueModels,
      timestamp: now,
    });

    let filtered = uniqueModels;
    if (options?.search && options.search.trim()) {
      const q = options.search.trim().toLowerCase();
      filtered = filtered.filter((m) => m.toLowerCase().includes(q));
    }

    return { data: filtered, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Eccezione imprevista caricamento modelli';
    return { data: [], error: message };
  }
}

/**
 * Recupera tutte le serie / generazioni disponibili per una determinata marca e modello.
 */
export async function fetchCatalogGenerations(
  make: string,
  model: string,
  options?: { forceRefresh?: boolean }
): Promise<{ data: string[]; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: [], error: 'Client Supabase non inizializzato' };
  }

  if (!make || !model) {
    return { data: [], error: null };
  }

  const cleanMake = make.trim();
  const cleanModel = model.trim();
  const canonical = getCanonicalMakeName(cleanMake);
  const cacheKey = `${canonical.toLowerCase()}::${cleanModel.toLowerCase()}`;
  const now = Date.now();

  const cached = catalogCache.generationsByModel.get(cacheKey);
  if (!options?.forceRefresh && cached && now - cached.timestamp < CACHE_TTL_MS) {
    return { data: cached.generations, error: null };
  }

  try {
    const rawValues = getRawMakeValues(canonical);

    let req = client
      .from('vehicles')
      .select('generation')
      .ilike('model', cleanModel)
      .not('generation', 'is', null)
      .limit(1000);

    if (rawValues.length === 1) {
      req = req.ilike('make', rawValues[0]);
    } else {
      req = req.in('make', rawValues);
    }

    const { data, error } = await req;

    if (error) {
      return {
        data: [],
        error: `Errore caricamento generazioni: ${error.message}`,
      };
    }

    const uniqueGenerations = Array.from(
      new Set(
        (data || [])
          .map((row) => row.generation?.trim())
          .filter((g): g is string => Boolean(g))
      )
    ).sort((a, b) => a.localeCompare(b, 'it', { sensitivity: 'base' }));

    catalogCache.generationsByModel.set(cacheKey, {
      generations: uniqueGenerations,
      timestamp: now,
    });

    return { data: uniqueGenerations, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Eccezione imprevista caricamento generazioni';
    return { data: [], error: message };
  }
}

/**
 * Recupera TUTTE le varianti tecniche (motorizzazioni, carrozzerie, anni) per marca e modello.
 * Elimina qualsiasi limite arbitrario (recuperando ad esempio tutti i 462 allestimenti della Golf).
 */
export async function fetchCatalogVariants(params: {
  make: string;
  model: string;
  generation?: string | null;
  year?: number | null;
  fuelType?: string | null;
  forceRefresh?: boolean;
}): Promise<{ data: CatalogVehicle[]; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: [], error: 'Client Supabase non inizializzato' };
  }

  const { make, model, generation, year, fuelType, forceRefresh } = params;
  if (!make || !model) {
    return { data: [], error: null };
  }

  const cleanMake = make.trim();
  const cleanModel = model.trim();
  const cleanGen = generation?.trim() || '';
  const canonical = getCanonicalMakeName(cleanMake);
  const cacheKey = `${canonical.toLowerCase()}::${cleanModel.toLowerCase()}::${cleanGen.toLowerCase()}::${year || ''}::${fuelType || ''}`;
  const now = Date.now();

  const cached = catalogCache.variantsCache.get(cacheKey);
  if (!forceRefresh && cached && now - cached.timestamp < CACHE_TTL_MS) {
    return { data: cached.variants, error: null };
  }

  try {
    const rawValues = getRawMakeValues(canonical);

    // 1. Costruzione base query
    let baseQuery = client
      .from('vehicles')
      .select('*', { count: 'exact' })
      .ilike('model', cleanModel);

    if (rawValues.length === 1) {
      baseQuery = baseQuery.ilike('make', rawValues[0]);
    } else {
      baseQuery = baseQuery.in('make', rawValues);
    }

    if (cleanGen) {
      baseQuery = baseQuery.eq('generation', cleanGen);
    }

    if (year && !isNaN(Number(year))) {
      const y = Number(year);
      baseQuery = baseQuery
        .lte('year_from', y)
        .or(`year_to.gte.${y},year_to.is.null`);
    }

    if (fuelType && fuelType !== 'all') {
      baseQuery = baseQuery.ilike('fuel_type', `%${fuelType.trim()}%`);
    }

    // 2. Verifica se il totale supera il limite di una singola pagina (1000)
    const { data: firstPage, count, error: firstErr } = await baseQuery
      .order('year_from', { ascending: false, nullsFirst: false })
      .order('version', { ascending: true })
      .range(0, 999);

    if (firstErr) {
      return {
        data: [],
        error: `Errore caricamento varianti dal catalogo: ${firstErr.message}`,
      };
    }

    let allVariants = firstPage || [];
    const totalCount = count || allVariants.length;

    // Se ci sono più di 1000 varianti (raro per singolo modello, ma gestito compliant)
    if (totalCount > 1000) {
      const batchSize = 1000;
      const numBatches = Math.ceil(totalCount / batchSize);
      const remainingPromises = [];

      for (let i = 1; i < numBatches; i++) {
        const from = i * batchSize;
        const to = from + batchSize - 1;

        let pageReq = client
          .from('vehicles')
          .select('*')
          .ilike('model', cleanModel)
          .range(from, to)
          .order('year_from', { ascending: false, nullsFirst: false })
          .order('version', { ascending: true });

        if (rawValues.length === 1) {
          pageReq = pageReq.ilike('make', rawValues[0]);
        } else {
          pageReq = pageReq.in('make', rawValues);
        }

        if (cleanGen) pageReq = pageReq.eq('generation', cleanGen);
        if (year && !isNaN(Number(year))) {
          const y = Number(year);
          pageReq = pageReq.lte('year_from', y).or(`year_to.gte.${y},year_to.is.null`);
        }
        if (fuelType && fuelType !== 'all') {
          pageReq = pageReq.ilike('fuel_type', `%${fuelType.trim()}%`);
        }

        remainingPromises.push(pageReq);
      }

      const remainingResponses = await Promise.all(remainingPromises);
      for (const res of remainingResponses) {
        if (res.data) allVariants = allVariants.concat(res.data);
      }
    }

    // Deduplicazione per ID primario
    const seenIds = new Set<string>();
    const deduplicatedVariants: CatalogVehicle[] = [];
    for (const v of allVariants) {
      if (!seenIds.has(v.id)) {
        seenIds.add(v.id);
        deduplicatedVariants.push(v);
      }
    }

    catalogCache.variantsCache.set(cacheKey, {
      variants: deduplicatedVariants,
      timestamp: now,
    });

    return { data: deduplicatedVariants, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Eccezione imprevista caricamento varianti';
    return { data: [], error: message };
  }
}

/**
 * Esegue una ricerca globale multi-token nel catalogo centrale public.vehicles.
 * Gestisce ricerche multi-parola come "Fiat Panda 1.2", "Golf TDI", "Panda 4x4", o anni come "2018".
 */
export async function searchCatalogVehicles(
  query: string,
  limit: number = 60,
  options?: {
    year?: number | null;
    fuelType?: string | null;
  }
): Promise<{ data: CatalogVehicle[]; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: [], error: 'Client Supabase non inizializzato' };
  }

  const cleanQuery = query.trim();
  if (!cleanQuery) {
    return { data: [], error: null };
  }

  try {
    const tokens = cleanQuery.split(/\s+/).filter(Boolean);
    let req = client.from('vehicles').select('*');

    // Separa eventuali token a 4 cifre rappresentanti anni (es. 2015, 2018, 1999)
    const textTokens: string[] = [];
    for (const t of tokens) {
      const num = Number(t);
      if (/^\d{4}$/.test(t) && num >= 1950 && num <= 2035) {
        req = req.lte('year_from', num).or(`year_to.gte.${num},year_to.is.null`);
      } else {
        textTokens.push(t);
      }
    }

    // Per ogni token testuale, richiede che corrisponda a uno dei campi informativi principali
    for (const token of textTokens) {
      const sanitized = token.replace(/[%*,\\[\]()":]/g, '').trim();
      if (sanitized) {
        req = req.or(
          `make.ilike.%${sanitized}%,model.ilike.%${sanitized}%,generation.ilike.%${sanitized}%,version.ilike.%${sanitized}%,engine.ilike.%${sanitized}%,power.ilike.%${sanitized}%,fuel_type.ilike.%${sanitized}%,external_vehicle_id.ilike.%${sanitized}%`
        );
      }
    }

    if (options?.year && !isNaN(Number(options.year))) {
      const y = Number(options.year);
      req = req.lte('year_from', y).or(`year_to.gte.${y},year_to.is.null`);
    }

    if (options?.fuelType && options.fuelType !== 'all') {
      req = req.ilike('fuel_type', `%${options.fuelType.trim()}%`);
    }

    const { data, error } = await req
      .order('make', { ascending: true })
      .order('model', { ascending: true })
      .order('year_from', { ascending: false, nullsFirst: false })
      .limit(Math.min(limit, 200));

    if (error) {
      return {
        data: [],
        error: `Errore ricerca catalogo: ${error.message}`,
      };
    }

    // Deduplicazione per ID
    const seen = new Set<string>();
    const unique = (data || []).filter((v) => {
      if (seen.has(v.id)) return false;
      seen.add(v.id);
      return true;
    });

    return { data: unique, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Eccezione imprevista durante la ricerca nel catalogo';
    return { data: [], error: message };
  }
}

/**
 * Navigazione paginata server-side della banca dati completa di 11.346 veicoli.
 * Consente di visualizzare e filtrare l'intero catalogo senza limiti di visualizzazione.
 */
export async function browseCatalogVehicles(params: {
  page: number;
  pageSize: number;
  filters: CatalogBrowseFilters;
}): Promise<{ data: CatalogVehicle[]; totalCount: number; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: [], totalCount: 0, error: 'Client Supabase non inizializzato' };
  }

  try {
    const { page, pageSize, filters } = params;
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    let query = client
      .from('vehicles')
      .select('*', { count: 'exact' });

    // Filtro Marca (con normalizzazione valori multipli)
    if (filters.make && filters.make.trim()) {
      const canonical = getCanonicalMakeName(filters.make);
      const rawValues = getRawMakeValues(canonical);
      if (rawValues.length === 1) {
        query = query.ilike('make', rawValues[0]);
      } else {
        query = query.in('make', rawValues);
      }
    }

    // Filtro Modello
    if (filters.model && filters.model.trim()) {
      query = query.ilike('model', filters.model.trim());
    }

    // Filtro Generazione
    if (filters.generation && filters.generation.trim()) {
      query = query.eq('generation', filters.generation.trim());
    }

    // Filtro Anno
    if (filters.year && !isNaN(Number(filters.year))) {
      const y = Number(filters.year);
      query = query.lte('year_from', y).or(`year_to.gte.${y},year_to.is.null`);
    }

    // Filtro Carburante
    if (filters.fuelType && filters.fuelType !== 'all') {
      query = query.ilike('fuel_type', `%${filters.fuelType.trim()}%`);
    }

    // Filtro Carrozzeria
    if (filters.bodyStyle && filters.bodyStyle !== 'all') {
      query = query.ilike('body_style', `%${filters.bodyStyle.trim()}%`);
    }

    // Filtro Ricerca libera multi-parola
    if (filters.search && filters.search.trim()) {
      const tokens = filters.search.trim().split(/\s+/).filter(Boolean);
      for (const t of tokens) {
        const sanitized = t.replace(/[%*,\\[\]()":]/g, '').trim();
        if (/^\d{4}$/.test(t) && Number(t) >= 1950 && Number(t) <= 2035) {
          const num = Number(t);
          query = query.lte('year_from', num).or(`year_to.gte.${num},year_to.is.null`);
        } else if (sanitized) {
          query = query.or(
            `make.ilike.%${sanitized}%,model.ilike.%${sanitized}%,generation.ilike.%${sanitized}%,version.ilike.%${sanitized}%,engine.ilike.%${sanitized}%,power.ilike.%${sanitized}%,fuel_type.ilike.%${sanitized}%`
          );
        }
      }
    }

    // Ordinamento
    query = query
      .order('make', { ascending: true })
      .order('model', { ascending: true })
      .order('year_from', { ascending: false, nullsFirst: false })
      .range(from, to);

    const { data, count, error } = await query;

    if (error) {
      return {
        data: [],
        totalCount: 0,
        error: `Errore consultazione catalogo: ${error.message}`,
      };
    }

    return {
      data: data || [],
      totalCount: count || 0,
      error: null,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Eccezione durante la navigazione del catalogo';
    return { data: [], totalCount: 0, error: message };
  }
}

/**
 * Recupera un veicolo dal catalogo centrale public.vehicles tramite il suo ID univoco (UUID),
 * con fallback per external_vehicle_id.
 */
export async function fetchCatalogVehicleById(
  id: string
): Promise<{ data: CatalogVehicle | null; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: null, error: 'Client Supabase non inizializzato' };
  }

  const cleanId = id?.trim();
  if (!cleanId) {
    return { data: null, error: 'ID veicolo catalogo non specificato' };
  }

  try {
    // 1. Ricerca prioritaria per chiave primaria UUID
    const { data, error } = await client
      .from('vehicles')
      .select('*')
      .eq('id', cleanId)
      .maybeSingle();

    if (!error && data) {
      return { data, error: null };
    }

    // 2. Fallback per external_vehicle_id (se l'identificatore è uno slug legacy)
    const { data: fallbackData, error: fallbackError } = await client
      .from('vehicles')
      .select('*')
      .eq('external_vehicle_id', cleanId)
      .maybeSingle();

    if (fallbackError) {
      return {
        data: null,
        error: `Errore durante la lettura del catalogo: ${fallbackError.message}`,
      };
    }

    return { data: fallbackData || null, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Errore imprevisto durante la lettura del catalogo';
    return { data: null, error: message };
  }
}

/**
 * Verifica se un veicolo è già presente nel catalogo prima di qualsiasi operazione.
 * Utilizza l'ID UUID come identificatore principale; in alternativa, confronta la combinazione
 * marca, modello, generazione, anno_inizio, motore e versione per evitare duplicati senza unire varianti diverse.
 */
export async function checkVehicleExistsInCatalog(
  candidate: Partial<CatalogVehicle>
): Promise<{ exists: boolean; existingVehicle: CatalogVehicle | null; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { exists: false, existingVehicle: null, error: 'Client Supabase non disponibile' };
  }

  try {
    // 1. Controllo per ID UUID
    if (candidate.id && candidate.id.trim()) {
      const { data } = await client
        .from('vehicles')
        .select('*')
        .eq('id', candidate.id.trim())
        .maybeSingle();

      if (data) {
        return { exists: true, existingVehicle: data, error: null };
      }
    }

    // 2. Controllo per external_vehicle_id
    if (candidate.external_vehicle_id && candidate.external_vehicle_id.trim()) {
      const { data } = await client
        .from('vehicles')
        .select('*')
        .eq('external_vehicle_id', candidate.external_vehicle_id.trim())
        .maybeSingle();

      if (data) {
        return { exists: true, existingVehicle: data, error: null };
      }
    }

    // 3. Controllo per campi pertinenti combinati (marca, modello, generazione, versione, motore, anno)
    if (candidate.make && candidate.model) {
      let q = client
        .from('vehicles')
        .select('*')
        .ilike('make', candidate.make.trim())
        .ilike('model', candidate.model.trim());

      if (candidate.generation) {
        q = q.eq('generation', candidate.generation.trim());
      }
      if (candidate.version) {
        q = q.eq('version', candidate.version.trim());
      }
      if (candidate.engine) {
        q = q.eq('engine', candidate.engine.trim());
      }
      if (candidate.year_from) {
        q = q.eq('year_from', candidate.year_from);
      }

      const { data } = await q.maybeSingle();
      if (data) {
        return { exists: true, existingVehicle: data, error: null };
      }
    }

    return { exists: false, existingVehicle: null, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Errore verifica esistenza veicolo';
    return { exists: false, existingVehicle: null, error: msg };
  }
}


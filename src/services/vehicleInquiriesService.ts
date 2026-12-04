import { getSupabaseClient } from './supabaseClient';
import { isSchemaMissingError } from './vehicleMediaService';
import type { Database } from '../types/database.types';
import type {
  EnrichedVehiclePartInquiry,
  VehiclePartInquiry,
  VehiclePartInquiryStatus,
} from '../types/vehicles';

export interface FetchInquiriesParams {
  sellerId: string;
  vehicleId?: string;
  status?: VehiclePartInquiryStatus | 'all';
  search?: string;
}

export interface FetchInquiriesResponse {
  data: EnrichedVehiclePartInquiry[];
  schemaMissing: boolean;
  schemaMissingReason?: string | null;
  error: string | null;
}

export function normalizeInquiryStatus(raw?: string | null): VehiclePartInquiryStatus {
  switch (raw) {
    case 'nuova':
    case 'new':
      return 'nuova';
    case 'in_gestione':
    case 'in_progress':
      return 'in_gestione';
    case 'risposta_inviata':
    case 'replied':
      return 'risposta_inviata';
    case 'chiusa':
    case 'closed':
      return 'chiusa';
    default:
      return 'nuova';
  }
}

export function getAllowedNextInquiryStatuses(
  current: VehiclePartInquiryStatus
): VehiclePartInquiryStatus[] {
  switch (current) {
    case 'nuova':
      return ['in_gestione', 'risposta_inviata', 'chiusa'];
    case 'in_gestione':
      return ['risposta_inviata', 'chiusa', 'nuova'];
    case 'risposta_inviata':
      return ['chiusa', 'in_gestione'];
    case 'chiusa':
      return ['in_gestione'];
    default:
      return ['nuova', 'in_gestione', 'risposta_inviata', 'chiusa'];
  }
}

function isTableItselfMissingError(
  err: { code?: string; message?: string } | null | undefined
): boolean {
  if (!err) return false;
  const msg = (err.message || '').toLowerCase();
  return (
    err.code === 'PGRST205' ||
    err.code === '42P01' ||
    msg.includes('could not find the table') ||
    (msg.includes('relation') && msg.includes('does not exist'))
  );
}

/**
 * Recupera le richieste ricambi dei clienti inviate sui veicoli completi in demolizione (`public.vehicle_part_inquiries`).
 * Scoped rigorosamente al `sellerId` del demolitore (o sede selezionata dall'admin).
 */
export async function fetchSellerVehicleInquiries(
  params: FetchInquiriesParams
): Promise<FetchInquiriesResponse> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: [], schemaMissing: false, error: 'Client Supabase non inizializzato' };
  }

  const applyInquiryFilters = <T extends { eq: Function; or: Function }>(query: T): T => {
    let q = query.eq('seller_id', params.sellerId);
    if (params.vehicleId) {
      q = q.eq('seller_vehicle_id', params.vehicleId);
    }
    if (params.status && params.status !== 'all') {
      q = q.eq('status', params.status);
    }
    if (params.search && params.search.trim()) {
      const term = params.search.trim().replace(/[%*,\\]/g, '');
      if (term) {
        q = q.or(
          `part_name.ilike.%${term}%,customer_name.ilike.%${term}%,customer_email.ilike.%${term}%,additional_notes.ilike.%${term}%,part_position.ilike.%${term}%`
        );
      }
    }
    return q;
  };

  try {
    // 1. Tentativo primario con embed relazionale seller_vehicles
    const primaryReq = applyInquiryFilters(
      client
        .from('vehicle_part_inquiries')
        .select(
          '*, vehicle:seller_vehicles(id, make, model, version, year, status, photo_url, created_at)'
        )
    )
      .order('created_at', { ascending: false })
      .limit(300);

    const { data, error } = await primaryReq;

    if (!error) {
      const rows = ((data || []) as unknown) as EnrichedVehiclePartInquiry[];
      return { data: rows, schemaMissing: false, schemaMissingReason: null, error: null };
    }

    // 2. Fallback senza join relazionale (protegge da eventuali discrepanze FK o cache relazioni PostgREST)
    const plainReq = applyInquiryFilters(
      client.from('vehicle_part_inquiries').select('*')
    )
      .order('created_at', { ascending: false })
      .limit(300);

    const { data: plainData, error: plainError } = await plainReq;

    if (!plainError) {
      const rawRows = (plainData || []) as VehiclePartInquiry[];
      const vehicleIds = Array.from(
        new Set(rawRows.map((r) => r.seller_vehicle_id).filter(Boolean))
      );

      let vehicleMap = new Map<
        string,
        NonNullable<EnrichedVehiclePartInquiry['vehicle']>
      >();

      if (vehicleIds.length > 0) {
        const { data: vData } = await client
          .from('seller_vehicles')
          .select('id, make, model, version, year, status, photo_url, created_at')
          .in('id', vehicleIds);

        if (vData) {
          vehicleMap = new Map(vData.map((v) => [v.id, v]));
        }
      }

      const enriched: EnrichedVehiclePartInquiry[] = rawRows.map((row) => ({
        ...row,
        vehicle: vehicleMap.get(row.seller_vehicle_id) || null,
      }));

      return { data: enriched, schemaMissing: false, schemaMissingReason: null, error: null };
    }

    // 3. Verifica diretta esistenza tabella prima di mostrare il banner di migrazione mancante
    if (isTableItselfMissingError(plainError)) {
      return {
        data: [],
        schemaMissing: true,
        schemaMissingReason: plainError.message || plainError.code || null,
        error: null,
      };
    }

    const { error: probeError } = await client
      .from('vehicle_part_inquiries')
      .select('id')
      .limit(1);

    if (probeError && isSchemaMissingError(probeError)) {
      return {
        data: [],
        schemaMissing: true,
        schemaMissingReason: probeError.message || probeError.code || null,
        error: null,
      };
    }

    if (isSchemaMissingError(plainError)) {
      return {
        data: [],
        schemaMissing: true,
        schemaMissingReason: plainError.message || plainError.code || null,
        error: null,
      };
    }

    return {
      data: [],
      schemaMissing: false,
      schemaMissingReason: null,
      error: `Errore caricamento richieste veicoli: ${plainError.message}`,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Eccezione caricamento richieste veicoli';
    return { data: [], schemaMissing: false, schemaMissingReason: null, error: msg };
  }
}

/**
 * Aggiorna stato e risposta operativa su `public.vehicle_part_inquiries`.
 * Utilizza la RPC condivisa `respond_vehicle_part_inquiry` con lock ottimistico su `version_num`
 * e fallback diretto RLS se necessario.
 */
export async function updateVehicleInquiryStatus(params: {
  sellerId: string;
  inquiryId: string;
  status: VehiclePartInquiryStatus;
  sellerResponse?: string | null;
  linkedInventoryId?: string | null;
  expectedVersion?: number | null;
  notifyBuyerId?: string | null;
  vehicleLabel?: string;
  requestedPartName?: string;
}): Promise<{ data: VehiclePartInquiry | null; conflictDetected?: boolean; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: null, error: 'Client Supabase non disponibile' };
  }

  try {
    const normalizedStatus = normalizeInquiryStatus(params.status);
    const trimmedResponse =
      params.sellerResponse !== undefined ? params.sellerResponse?.trim() || null : undefined;

    // 1. Tentativo tramite RPC condivisa con Autopia Shop
    const { data: rpcData, error: rpcErr } = await client.rpc('respond_vehicle_part_inquiry', {
      _inquiry_id: params.inquiryId,
      _status: normalizedStatus,
      _seller_response: trimmedResponse ?? null,
      _linked_inventory_id: params.linkedInventoryId ?? null,
      _expected_version: params.expectedVersion ?? null,
    });

    if (!rpcErr) {
      if (rpcData && typeof rpcData === 'object') {
        const resObj = rpcData as Record<string, unknown>;
        if (resObj.ok === false) {
          const code = String(resObj.code || '');
          const msg = String(resObj.message || 'Errore aggiornamento richiesta');
          if (code.includes('CONFLICT') || code.includes('CONFLITTO')) {
            return { data: null, conflictDetected: true, error: msg };
          }
          return { data: null, error: msg };
        }
      }

      const { data: refreshed } = await client
        .from('vehicle_part_inquiries')
        .select('*')
        .eq('id', params.inquiryId)
        .eq('seller_id', params.sellerId)
        .maybeSingle();

      return { data: refreshed || null, error: null };
    }

    // Se la RPC segnala conflitto ottimistico via RAISE EXCEPTION
    if (
      rpcErr.message &&
      (rpcErr.message.includes('CONFLITTO') || rpcErr.message.toLowerCase().includes('conflict'))
    ) {
      return {
        data: null,
        conflictDetected: true,
        error:
          'La richiesta è stata aggiornata nel frattempo da un altro client. Ricarica la lista prima di rispondere.',
      };
    }

    // Se la RPC non corrisponde alla firma / non è esposta, fallback diretto con controllo version_num
    if (!isSchemaMissingError(rpcErr)) {
      return { data: null, error: `Errore aggiornamento richiesta: ${rpcErr.message}` };
    }

    const now = new Date().toISOString();
    const updatePayload: Database['public']['Tables']['vehicle_part_inquiries']['Update'] = {
      status: normalizedStatus,
      updated_at: now,
    };

    if (trimmedResponse !== undefined) {
      updatePayload.seller_response = trimmedResponse;
    }

    if (params.linkedInventoryId !== undefined) {
      updatePayload.linked_inventory_id = params.linkedInventoryId || null;
    }

    if (normalizedStatus === 'risposta_inviata' || trimmedResponse) {
      updatePayload.responded_at = now;
    }

    if (typeof params.expectedVersion === 'number') {
      updatePayload.version_num = params.expectedVersion + 1;
    }

    let q = client
      .from('vehicle_part_inquiries')
      .update(updateBodyFilter(updatePayload))
      .eq('id', params.inquiryId)
      .eq('seller_id', params.sellerId);

    if (typeof params.expectedVersion === 'number') {
      q = q.eq('version_num', params.expectedVersion);
    }

    const { data, error } = await q.select('*').maybeSingle();

    if (error) {
      return { data: null, error: `Errore aggiornamento richiesta: ${error.message}` };
    }

    if (!data && typeof params.expectedVersion === 'number') {
      return {
        data: null,
        conflictDetected: true,
        error: 'Richiesta modificata nel frattempo da un altro operatore o da Autopia Shop.',
      };
    }

    if (
      params.notifyBuyerId &&
      normalizedStatus === 'risposta_inviata' &&
      trimmedResponse
    ) {
      await client
        .from('notifications')
        .insert({
          user_id: params.notifyBuyerId,
          type: 'vehicle_part_inquiry_replied',
          title: 'Risposta dal demolitore per il ricambio richiesto',
          body: `${params.requestedPartName || 'Ricambio'}${
            params.vehicleLabel ? ` (${params.vehicleLabel})` : ''
          }: ${trimmedResponse.slice(0, 140)}`,
          link: null,
          channel: 'in_app',
        })
        .then(() => undefined);
    }

    return { data: data || null, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Eccezione aggiornamento richiesta';
    return { data: null, error: msg };
  }
}

function updateBodyFilter<T extends Record<string, unknown>>(obj: T): T {
  return obj;
}

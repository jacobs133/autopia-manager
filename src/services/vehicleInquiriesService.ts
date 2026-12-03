import { getSupabaseClient } from './supabaseClient';
import { isSchemaMissingError } from './vehicleMediaService';
import type { Database } from '../types/database.types';
import type {
  EnrichedVehiclePartInquiry,
  SellerVehiclePartRequest,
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
  error: string | null;
}

export function normalizeInquiryStatus(raw?: string | null): VehiclePartInquiryStatus {
  if (raw === 'new' || raw === 'in_progress' || raw === 'replied' || raw === 'closed') {
    return raw;
  }
  return 'new';
}

export function getAllowedNextInquiryStatuses(
  current: VehiclePartInquiryStatus
): VehiclePartInquiryStatus[] {
  switch (current) {
    case 'new':
      return ['in_progress', 'replied', 'closed'];
    case 'in_progress':
      return ['replied', 'closed', 'new'];
    case 'replied':
      return ['closed', 'in_progress'];
    case 'closed':
      return ['in_progress'];
    default:
      return ['new', 'in_progress', 'replied', 'closed'];
  }
}

/**
 * Recupera le richieste ricambi dei clienti inviate sui veicoli completi in demolizione.
 * Scoped rigorosamente al `sellerId` del demolitore (o sede selezionata dall'admin).
 */
export async function fetchSellerVehicleInquiries(
  params: FetchInquiriesParams
): Promise<FetchInquiriesResponse> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: [], schemaMissing: false, error: 'Client Supabase non inizializzato' };
  }

  try {
    let req = client
      .from('seller_vehicle_part_requests')
      .select(
        '*, vehicle:seller_vehicles(id, make, model, version, year, internal_code, shop_status, photo_url)'
      )
      .eq('seller_id', params.sellerId)
      .order('created_at', { ascending: false })
      .limit(300);

    if (params.vehicleId) {
      req = req.eq('seller_vehicle_id', params.vehicleId);
    }

    if (params.status && params.status !== 'all') {
      req = req.eq('status', params.status);
    }

    if (params.search && params.search.trim()) {
      const term = params.search.trim().replace(/[%*,\\]/g, '');
      if (term) {
        req = req.or(
          `requested_part_name.ilike.%${term}%,requester_name.ilike.%${term}%,requester_email.ilike.%${term}%,requested_part_notes.ilike.%${term}%`
        );
      }
    }

    const { data, error } = await req;

    if (error) {
      if (isSchemaMissingError(error)) {
        return { data: [], schemaMissing: true, error: null };
      }
      return {
        data: [],
        schemaMissing: false,
        error: `Errore caricamento richieste veicoli: ${error.message}`,
      };
    }

    const rows = ((data || []) as unknown) as EnrichedVehiclePartInquiry[];
    return { data: rows, schemaMissing: false, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Eccezione caricamento richieste veicoli';
    return { data: [], schemaMissing: false, error: msg };
  }
}

/**
 * Aggiorna lo stato e l'eventuale risposta operativa di una richiesta ricambio su veicolo completo.
 * Non modifica mai automaticamente lo stato o la disponibilità dei ricambi a magazzino.
 */
export async function updateVehicleInquiryStatus(params: {
  sellerId: string;
  inquiryId: string;
  status: VehiclePartInquiryStatus;
  sellerResponse?: string | null;
  linkedInventoryId?: string | null;
  notifyBuyerId?: string | null;
  vehicleLabel?: string;
  requestedPartName?: string;
}): Promise<{ data: SellerVehiclePartRequest | null; error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { data: null, error: 'Client Supabase non disponibile' };
  }

  try {
    const now = new Date().toISOString();
    const updatePayload: Database['public']['Tables']['seller_vehicle_part_requests']['Update'] = {
      status: params.status,
      updated_at: now,
    };

    if (params.sellerResponse !== undefined) {
      updatePayload.seller_response = params.sellerResponse?.trim() || null;
    }

    if (params.linkedInventoryId !== undefined) {
      updatePayload.linked_inventory_id = params.linkedInventoryId || null;
    }

    if (params.status === 'replied' || (params.sellerResponse && params.sellerResponse.trim())) {
      updatePayload.responded_at = now;
    }

    const { data, error } = await client
      .from('seller_vehicle_part_requests')
      .update(updatePayload)
      .eq('id', params.inquiryId)
      .eq('seller_id', params.sellerId)
      .select('*')
      .single();

    if (error) {
      return { data: null, error: `Errore aggiornamento richiesta: ${error.message}` };
    }

    // Se il cliente era autenticato su Autopia Shop e il demolitore invia risposta, crea notifica in-app
    if (params.notifyBuyerId && params.status === 'replied' && params.sellerResponse?.trim()) {
      await client
        .from('notifications')
        .insert({
          user_id: params.notifyBuyerId,
          type: 'donor_vehicle_part_reply',
          title: 'Risposta dal demolitore per il ricambio richiesto',
          body: `${params.requestedPartName || 'Ricambio'}${
            params.vehicleLabel ? ` (${params.vehicleLabel})` : ''
          }: ${params.sellerResponse.trim().slice(0, 140)}`,
          link: null,
          channel: 'in_app',
        })
        .then(() => undefined);
    }

    return { data, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Eccezione aggiornamento richiesta';
    return { data: null, error: msg };
  }
}

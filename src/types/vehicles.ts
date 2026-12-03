import type { Database } from './database.types';
import type { InventoryItem } from './inventory';

export type SellerVehicle = Database['public']['Tables']['seller_vehicles']['Row'];
export type SellerVehicleInsert = Database['public']['Tables']['seller_vehicles']['Insert'];
export type SellerVehicleUpdate = Database['public']['Tables']['seller_vehicles']['Update'];

export type SellerVehicleImage = Database['public']['Tables']['seller_vehicle_images']['Row'];
export type SellerVehicleImageInsert = Database['public']['Tables']['seller_vehicle_images']['Insert'];

export type SellerVehiclePartRequest =
  Database['public']['Tables']['seller_vehicle_part_requests']['Row'];
export type SellerVehiclePartRequestUpdate =
  Database['public']['Tables']['seller_vehicle_part_requests']['Update'];

export type PublicShopVehicle = Database['public']['Views']['public_shop_vehicles']['Row'];

export type CatalogVehicle = Database['public']['Tables']['vehicles']['Row'];
export type CatalogVehicleInsert = Database['public']['Tables']['vehicles']['Insert'];
export type CatalogVehicleUpdate = Database['public']['Tables']['vehicles']['Update'];

export type ShopVehicleStatus = 'draft' | 'published' | 'unavailable' | 'archived';

export type VehicleImageCategory =
  | 'front'
  | 'rear'
  | 'side'
  | 'engine_bay'
  | 'interior'
  | 'detail';

export type VehiclePartInquiryStatus = 'new' | 'in_progress' | 'replied' | 'closed';

export interface VehicleFilters {
  search?: string;
  status?: string;
  shopStatus?: ShopVehicleStatus | 'all';
  year?: number | null;
  fuelType?: string;
}

export interface CatalogMakeInfo {
  name: string;
  count: number;
  rawValues: string[];
}

export interface CatalogBrowseFilters {
  search?: string;
  make?: string;
  model?: string;
  generation?: string;
  year?: number | null;
  fuelType?: string;
  bodyStyle?: string;
}

export interface CatalogCacheStats {
  totalVehicles: number;
  totalMakes: number;
  isCached: boolean;
  lastFetched: string | null;
}

export interface VehiclePartsSummary {
  totalExtracted: number;
  publishedOnline: number;
  soldCount: number;
  reservedCount: number;
  draftCount: number;
  items: InventoryItem[];
}

export interface DonorSchemaCapabilities {
  extendedColumnsAvailable: boolean;
  imagesTableAvailable: boolean;
  inquiriesTableAvailable: boolean;
  checkedAt: string;
}

export interface PublicVehicleShopPayload {
  id: string;
  seller_id: string;
  catalog_vehicle_id: string | null;
  internal_code: string | null;
  make: string;
  model: string;
  version: string | null;
  generation: string | null;
  year: number | null;
  engine: string | null;
  displacement: string | null;
  power: string | null;
  fuel_type: string | null;
  transmission: string | null;
  body_style: string | null;
  mileage: number | null;
  color: string | null;
  public_description: string | null;
  photo_url: string | null;
  shop_status: ShopVehicleStatus;
}

export interface EnrichedVehiclePartInquiry extends SellerVehiclePartRequest {
  vehicle?: Pick<
    SellerVehicle,
    'id' | 'make' | 'model' | 'version' | 'year' | 'internal_code' | 'shop_status' | 'photo_url'
  > | null;
}

export const VEHICLE_STATUS_OPTIONS: { value: string; label: string; color: string }[] = [
  { value: 'in_attesa', label: 'In attesa di bonifica', color: 'bg-amber-50 text-amber-800 border-amber-200' },
  { value: 'bonificato', label: 'Bonificato / Sicuro', color: 'bg-sky-50 text-sky-800 border-sky-200' },
  { value: 'in_smontaggio', label: 'In smontaggio ricambi', color: 'bg-teal-50 text-teal-800 border-teal-200' },
  { value: 'completato', label: 'Smontaggio completato', color: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  { value: 'demolito', label: 'Carcassa rottamata/pressata', color: 'bg-slate-100 text-slate-700 border-slate-200' },
];

export const SHOP_VEHICLE_STATUS_OPTIONS: {
  value: ShopVehicleStatus;
  label: string;
  shortLabel: string;
  description: string;
  tone: 'brand' | 'success' | 'warning' | 'danger' | 'info' | 'neutral';
}[] = [
  {
    value: 'draft',
    label: 'In lavorazione',
    shortLabel: 'In lavorazione',
    description: 'Scheda interna: non ancora visibile ai clienti su Autopia Shop.',
    tone: 'neutral',
  },
  {
    value: 'published',
    label: 'Pubblicato su Autopia Shop',
    shortLabel: 'Pubblicato',
    description: 'Visibile su Autopia Shop come veicolo completo con ricambi su richiesta.',
    tone: 'success',
  },
  {
    value: 'unavailable',
    label: 'Temporaneamente non disponibile',
    shortLabel: 'Non disponibile',
    description: 'Sospeso temporaneamente dalla vetrina pubblica di Autopia Shop.',
    tone: 'warning',
  },
  {
    value: 'archived',
    label: 'Archiviato',
    shortLabel: 'Archiviato',
    description: 'Veicolo archiviato e rimosso dalla vetrina attiva clienti.',
    tone: 'danger',
  },
];

export const VEHICLE_IMAGE_CATEGORIES: {
  value: VehicleImageCategory;
  label: string;
}[] = [
  { value: 'front', label: 'Vista anteriore' },
  { value: 'rear', label: 'Vista posteriore' },
  { value: 'side', label: 'Vista laterale' },
  { value: 'engine_bay', label: 'Vano motore' },
  { value: 'interior', label: 'Interni' },
  { value: 'detail', label: 'Dettagli utili' },
];

export const VEHICLE_INQUIRY_STATUS_OPTIONS: {
  value: VehiclePartInquiryStatus;
  label: string;
  tone: 'brand' | 'success' | 'warning' | 'danger' | 'info' | 'neutral';
}[] = [
  { value: 'new', label: 'Nuova', tone: 'warning' },
  { value: 'in_progress', label: 'In gestione', tone: 'info' },
  { value: 'replied', label: 'Risposta inviata', tone: 'success' },
  { value: 'closed', label: 'Chiusa', tone: 'neutral' },
];

export const FUEL_TYPE_OPTIONS = [
  'Benzina',
  'Diesel',
  'Ibrida (Benzina/Elettrico)',
  'Ibrida (Diesel/Elettrico)',
  'Elettrica',
  'GPL',
  'Metano',
];

export const TRANSMISSION_OPTIONS = [
  'Manuale',
  'Automatico',
  'Sequenziale',
  'CVT',
];

export const BODY_STYLE_OPTIONS = [
  'Berlina',
  'Station Wagon',
  'SUV / Crossover',
  'Monovolume',
  'Coupé',
  'Cabriolet',
  'Furgone / Commerciale',
  'Pick-up',
];

export function normalizeShopVehicleStatus(raw?: string | null): ShopVehicleStatus {
  if (raw === 'published' || raw === 'unavailable' || raw === 'archived' || raw === 'draft') {
    return raw;
  }
  return 'draft';
}

export function getVehicleInternalCode(vehicle: Partial<SellerVehicle>): string {
  if (vehicle.internal_code && vehicle.internal_code.trim()) {
    return vehicle.internal_code.trim();
  }
  if (vehicle.id) {
    const yr = vehicle.created_at ? new Date(vehicle.created_at).getFullYear() : new Date().getFullYear();
    return `VD-${yr}-${vehicle.id.slice(0, 6).toUpperCase()}`;
  }
  return 'VD-NUOVO';
}

export function extractVehicleMileage(vehicle: Partial<SellerVehicle>): number | null {
  if (typeof vehicle.mileage === 'number' && !Number.isNaN(vehicle.mileage) && vehicle.mileage >= 0) {
    return vehicle.mileage;
  }
  const kmMatch = vehicle.notes?.match(/\[Km:\s*([^\]]+)\]/i);
  if (kmMatch) {
    const digits = kmMatch[1].replace(/\D/g, '');
    if (digits) {
      const parsed = parseInt(digits, 10);
      return Number.isNaN(parsed) ? null : parsed;
    }
  }
  return null;
}

/**
 * Rimuove qualsiasi riferimento sensibile (targa, VIN, codice fiscale, dati proprietario)
 * prima di produrre il payload destinato ad Autopia Shop.
 */
export function buildPrivacySafeShopPayload(
  vehicle: SellerVehicle
): PublicVehicleShopPayload {
  const mileage = extractVehicleMileage(vehicle);
  let safeDesc = vehicle.public_description?.trim() || null;

  if (safeDesc) {
    if (vehicle.plate && vehicle.plate.trim().length >= 4) {
      const escapedPlate = vehicle.plate.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      safeDesc = safeDesc.replace(new RegExp(escapedPlate, 'gi'), '[dato riservato]');
    }
    if (vehicle.vin && vehicle.vin.trim().length >= 6) {
      const escapedVin = vehicle.vin.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      safeDesc = safeDesc.replace(new RegExp(escapedVin, 'gi'), '[dato riservato]');
    }
  }

  return {
    id: vehicle.id,
    seller_id: vehicle.seller_id,
    catalog_vehicle_id: vehicle.catalog_vehicle_id || null,
    internal_code: getVehicleInternalCode(vehicle),
    make: vehicle.make,
    model: vehicle.model,
    version: vehicle.version || null,
    generation: vehicle.generation || null,
    year: vehicle.year || null,
    engine: vehicle.engine || null,
    displacement: vehicle.displacement || null,
    power: vehicle.power || null,
    fuel_type: vehicle.fuel_type || null,
    transmission: vehicle.transmission || null,
    body_style: vehicle.body_style || null,
    mileage,
    color: vehicle.color || null,
    public_description: safeDesc,
    photo_url: vehicle.photo_url || null,
    shop_status: normalizeShopVehicleStatus(vehicle.shop_status),
  };
}

import React, { useState, useEffect, useCallback } from 'react';
import {
  X,
  Car,
  Calendar,
  MapPin,
  Edit2,
  Trash2,
  Package,
  Store,
  CheckCircle2,
  AlertTriangle,
  Database as DatabaseIcon,
  Loader2,
  PauseCircle,
  Archive,
  PlayCircle,
  Lock,
  ShieldCheck,
  Camera,
  MessageSquare,
  Plus,
  ClipboardList,
  Sparkles,
} from 'lucide-react';
import type {
  SellerVehicle,
  SellerVehicleImage,
  CatalogVehicle,
  ShopVehicleStatus,
  VehiclePartsSummary,
  EnrichedVehiclePartInquiry,
} from '../../types/vehicles';
import {
  VEHICLE_STATUS_OPTIONS,
  LEGACY_VEHICLE_STATUS_META,
  SHOP_VEHICLE_STATUS_OPTIONS,
  VEHICLE_IMAGE_CATEGORIES,
  VEHICLE_INQUIRY_STATUS_OPTIONS,
  extractVehicleMileage,
  getVehicleInternalCode,
  normalizeShopVehicleStatus,
  normalizeVehicleImageCategory,
  buildPrivacySafeShopPayload,
} from '../../types/vehicles';
import {
  fetchCatalogVehicleById,
  fetchVehiclePartsSummary,
  computeUncataloguedChecklist,
  updateVehicleShopPublicationStatus,
  type UncataloguedChecklistGroup,
} from '../../services/vehiclesService';
import { fetchVehicleImages } from '../../services/vehicleMediaService';
import {
  fetchSellerVehicleInquiries,
  normalizeInquiryStatus,
  updateVehicleInquiryStatus,
} from '../../services/vehicleInquiriesService';
import { Button, StatusBadge, AlertBanner, uiClasses } from '../ui/DesignSystem';

interface VehicleDetailsModalProps {
  sellerId: string;
  vehicle: SellerVehicle | null;
  onClose: () => void;
  onEdit: (vehicle: SellerVehicle) => void;
  onDelete: (vehicle: SellerVehicle) => void;
  onVehicleUpdated?: (vehicle: SellerVehicle) => void;
  onExtractParts?: (vehicle: SellerVehicle) => void;
  onAddSinglePart?: (vehicle: SellerVehicle, prefillTitle?: string) => void;
}

type DetailsTab = 'overview' | 'parts' | 'inquiries';

export const VehicleDetailsModal: React.FC<VehicleDetailsModalProps> = ({
  sellerId,
  vehicle,
  onClose,
  onEdit,
  onDelete,
  onVehicleUpdated,
  onExtractParts,
  onAddSinglePart,
}) => {
  const [currentVehicle, setCurrentVehicle] = useState<SellerVehicle | null>(vehicle);
  const [activeTab, setActiveTab] = useState<DetailsTab>('overview');

  const [images, setImages] = useState<SellerVehicleImage[]>([]);
  const [selectedImage, setSelectedImage] = useState<SellerVehicleImage | null>(null);
  const [isLoadingMedia, setIsLoadingMedia] = useState(false);

  const [catalogVehicle, setCatalogVehicle] = useState<CatalogVehicle | null>(null);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(false);

  const [partsSummary, setPartsSummary] = useState<VehiclePartsSummary>({
    totalExtracted: 0,
    publishedOnline: 0,
    soldCount: 0,
    reservedCount: 0,
    draftCount: 0,
    items: [],
  });
  const [uncataloguedGroups, setUncataloguedGroups] = useState<UncataloguedChecklistGroup[]>([]);
  const [isLoadingParts, setIsLoadingParts] = useState(false);

  const [inquiries, setInquiries] = useState<EnrichedVehiclePartInquiry[]>([]);
  const [inquiriesSchemaMissing, setInquiriesSchemaMissing] = useState(false);
  const [isLoadingInquiries, setIsLoadingInquiries] = useState(false);
  const [replyTargetId, setReplyTargetId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');

  const [isChangingShopStatus, setIsChangingShopStatus] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [conflictRemote, setConflictRemote] = useState<SellerVehicle | null>(null);

  const loadVehicleDetails = useCallback(
    async (v: SellerVehicle) => {
      setIsLoadingMedia(true);
      setIsLoadingParts(true);
      setIsLoadingInquiries(true);

      const [mediaRes, partsRes, inqRes] = await Promise.all([
        fetchVehicleImages(v.id, v.photo_url, sellerId),
        fetchVehiclePartsSummary(sellerId, v.id),
        fetchSellerVehicleInquiries({ sellerId, vehicleId: v.id }),
      ]);

      setImages(mediaRes.data || []);
      setSelectedImage((mediaRes.data && mediaRes.data[0]) || null);
      setIsLoadingMedia(false);

      setPartsSummary(partsRes.data);
      setUncataloguedGroups(computeUncataloguedChecklist(partsRes.data.items));
      setIsLoadingParts(false);

      setInquiries(inqRes.data || []);
      setInquiriesSchemaMissing(inqRes.schemaMissing);
      setIsLoadingInquiries(false);

      if (v.catalog_vehicle_id) {
        setIsLoadingCatalog(true);
        fetchCatalogVehicleById(v.catalog_vehicle_id)
          .then((res) => setCatalogVehicle(res.data || null))
          .finally(() => setIsLoadingCatalog(false));
      } else {
        setCatalogVehicle(null);
      }
    },
    [sellerId]
  );

  useEffect(() => {
    setCurrentVehicle(vehicle);
    setStatusError(null);
    setStatusNotice(null);
    setConflictRemote(null);
    setActiveTab('overview');
    if (vehicle) {
      loadVehicleDetails(vehicle);
    }
  }, [vehicle, loadVehicleDetails]);

  if (!currentVehicle) return null;

  const shopStatus = normalizeShopVehicleStatus(currentVehicle.shop_status, currentVehicle.status);
  const shopMeta =
    SHOP_VEHICLE_STATUS_OPTIONS.find((o) => o.value === shopStatus) ||
    SHOP_VEHICLE_STATUS_OPTIONS[0];
  const yardStatusObj = VEHICLE_STATUS_OPTIONS.find((s) => s.value === currentVehicle.status) ||
    LEGACY_VEHICLE_STATUS_META[currentVehicle.status] || {
      label: currentVehicle.status || 'In lavorazione',
    };
  const safeShopPreview = buildPrivacySafeShopPayload(currentVehicle);
  const mileage = extractVehicleMileage(currentVehicle);
  const openInquiriesCount = inquiries.filter((i) =>
    ['nuova', 'in_gestione'].includes(normalizeInquiryStatus(i.status))
  ).length;

  const handleShopStatusTransition = async (
    nextStatus: ShopVehicleStatus,
    forceOverwrite = false
  ) => {
    setIsChangingShopStatus(true);
    setStatusError(null);
    setStatusNotice(null);
    setConflictRemote(null);

    const res = await updateVehicleShopPublicationStatus({
      sellerId,
      vehicleId: currentVehicle.id,
      nextShopStatus: nextStatus,
      expectedUpdatedAt: currentVehicle.updated_at,
      expectedVersion: currentVehicle.version_num ?? null,
      forceOverwrite,
    });

    setIsChangingShopStatus(false);

    if (res.conflictDetected) {
      setConflictRemote(res.latestRemoteVehicle || null);
      setStatusError(res.error || 'Conflitto di aggiornamento rilevato.');
      return;
    }

    if (res.error || !res.data) {
      setStatusError(res.error || 'Impossibile aggiornare stato Autopia Shop.');
      return;
    }

    setCurrentVehicle(res.data);
    onVehicleUpdated?.(res.data);
    const label = SHOP_VEHICLE_STATUS_OPTIONS.find((s) => s.value === nextStatus)?.label || nextStatus;
    setStatusNotice(`Stato vetrina aggiornato: "${label}".`);
  };

  const handleSaveInquiryReply = async (inq: EnrichedVehiclePartInquiry) => {
    const res = await updateVehicleInquiryStatus({
      sellerId,
      inquiryId: inq.id,
      status: 'risposta_inviata',
      sellerResponse: replyText,
      expectedVersion: inq.version_num,
      notifyBuyerId: inq.buyer_id,
      vehicleLabel: `${currentVehicle.make} ${currentVehicle.model}`,
      requestedPartName: inq.part_name,
    });

    if (res.error) {
      setStatusError(res.error);
      if (res.conflictDetected) {
        const refreshed = await fetchSellerVehicleInquiries({ sellerId, vehicleId: currentVehicle.id });
        setInquiries(refreshed.data || []);
      }
      return;
    }
    setReplyTargetId(null);
    setReplyText('');
    const refreshed = await fetchSellerVehicleInquiries({ sellerId, vehicleId: currentVehicle.id });
    setInquiries(refreshed.data || []);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F1615]/60 backdrop-blur-[2px] select-none font-sans">
      <div className="w-full max-w-4xl bg-white border border-[#DCE4E2] rounded-2xl shadow-2xl flex flex-col max-h-[92vh] overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-[#121B1A] text-white border-b border-[#253331] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#0A6256]/40 border border-[#198575]/40 text-[#5EEAD4] flex items-center justify-center shrink-0">
              <Car className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-[#1B2C29] border border-[#2D4540] text-[#5EEAD4]">
                  {getVehicleInternalCode(currentVehicle)}
                </span>
                <h2 className="text-base font-bold text-white truncate">
                  {currentVehicle.make} {currentVehicle.model}
                </h2>
                <StatusBadge tone={shopMeta.tone}>{shopMeta.shortLabel}</StatusBadge>
              </div>
              <p className="text-xs text-[#9AB0AC] mt-0.5 truncate">
                {currentVehicle.version || 'Versione non specificata'}
                {currentVehicle.year ? ` · Anno ${currentVehicle.year}` : ''} · Stato piazzale:{' '}
                {yardStatusObj.label}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="text-[#9AB0AC] hover:text-white hover:bg-white/10 p-1.5 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sub-Tabs */}
        <div className="px-6 py-2.5 bg-[#F6F8F8] border-b border-[#DCE4E2] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="inline-flex items-center gap-1 p-1 bg-[#E5ECEA] rounded-xl">
            <button
              type="button"
              onClick={() => setActiveTab('overview')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'overview' ? 'bg-[#121B1A] text-white' : 'text-[#455451]'
              }`}
            >
              <Store className="w-3.5 h-3.5" />
              <span>Scheda & Pubblicazione Shop</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('parts')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'parts' ? 'bg-[#121B1A] text-white' : 'text-[#455451]'
              }`}
            >
              <Package className="w-3.5 h-3.5" />
              <span>Ricambi Associati ({partsSummary.totalExtracted})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('inquiries')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'inquiries' ? 'bg-[#121B1A] text-white' : 'text-[#455451]'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Richieste Clienti ({inquiries.length})</span>
              {openInquiriesCount > 0 && (
                <span className="px-1.5 py-0.2 rounded bg-amber-600 text-white font-mono text-[10px]">
                  {openInquiriesCount}
                </span>
              )}
            </button>
          </div>

          <span className="text-[11px] font-mono text-[#5C6B68] tabular-nums">
            Aggiornato: {new Date(currentVehicle.updated_at).toLocaleDateString('it-IT')}
          </span>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
          {statusError && (
            <AlertBanner
              tone="danger"
              action={
                conflictRemote ? (
                  <div className="flex items-center gap-2">
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => {
                        setCurrentVehicle(conflictRemote);
                        setConflictRemote(null);
                        setStatusError(null);
                      }}
                    >
                      Ricarica remoto
                    </Button>
                    <Button
                      size="xs"
                      variant="danger"
                      onClick={() =>
                        handleShopStatusTransition(
                          normalizeShopVehicleStatus(conflictRemote.shop_status, conflictRemote.status),
                          true
                        )
                      }
                    >
                      Forza sincronizzazione
                    </Button>
                  </div>
                ) : undefined
              }
            >
              {statusError}
            </AlertBanner>
          )}
          {statusNotice && (
            <AlertBanner tone="success" onDismiss={() => setStatusNotice(null)}>
              {statusNotice}
            </AlertBanner>
          )}

          {/* TAB 1: PANORAMICA & PUBBLICAZIONE SHOP */}
          {activeTab === 'overview' && (
            <div className="space-y-5">
              {/* Controllo Pubblicazione Autopia Shop */}
              <div className="bg-[#F7FAF9] border border-[#C6DFDA] rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Store className="w-4 h-4 text-[#074E44]" />
                    <span className="font-bold text-[#131C1B]">Stato Autopia Shop:</span>
                    <StatusBadge tone={shopMeta.tone}>{shopMeta.label}</StatusBadge>
                  </div>
                  <p className="text-[11px] text-[#566663]">{shopMeta.description}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {shopStatus !== 'published' && (
                    <Button
                      variant="primary"
                      size="sm"
                      loading={isChangingShopStatus}
                      onClick={() => handleShopStatusTransition('published')}
                    >
                      <PlayCircle className="w-3.5 h-3.5" />
                      <span>
                        {shopStatus === 'draft' ? 'Pubblica su Autopia Shop' : 'Ripubblica su Shop'}
                      </span>
                    </Button>
                  )}

                  {shopStatus === 'published' && (
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={isChangingShopStatus}
                      onClick={() => handleShopStatusTransition('unavailable')}
                    >
                      <PauseCircle className="w-3.5 h-3.5 text-amber-700" />
                      <span>Sospendi temporaneamente</span>
                    </Button>
                  )}

                  {shopStatus !== 'archived' && (
                    <Button
                      variant="ghost"
                      size="sm"
                      loading={isChangingShopStatus}
                      onClick={() => handleShopStatusTransition('archived')}
                      className="text-red-700 hover:bg-red-50"
                    >
                      <Archive className="w-3.5 h-3.5" />
                      <span>Archivia</span>
                    </Button>
                  )}
                </div>
              </div>

              {/* Galleria Fotografica Veicolo */}
              <div className="bg-white border border-[#DCE4E2] rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[#131C1B] flex items-center gap-1.5">
                    <Camera className="w-4 h-4 text-[#074E44]" />
                    <span>Galleria Fotografica Veicolo ({images.length})</span>
                  </span>
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => {
                      onClose();
                      onEdit(currentVehicle);
                    }}
                  >
                    <Edit2 className="w-3 h-3" />
                    <span>Gestisci foto</span>
                  </Button>
                </div>

                {isLoadingMedia ? (
                  <div className="py-6 flex items-center justify-center gap-2 text-[#5C6B68]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#074E44]" />
                    <span>Caricamento galleria...</span>
                  </div>
                ) : images.length === 0 ? (
                  <p className="text-[11px] text-[#5C6B68] py-2">
                    Nessuna fotografia associata. Carica viste anteriori, posteriori, laterali, vano motore o interni dalla modifica scheda.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                    {selectedImage && (
                      <div className="md:col-span-7 relative rounded-xl overflow-hidden bg-[#F2F5F4] border border-[#E2E8E7] h-56">
                        <img
                          src={selectedImage.url}
                          alt={selectedImage.caption || `${currentVehicle.make} ${currentVehicle.model}`}
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between bg-[#121B1A]/80 backdrop-blur-xs text-white px-3 py-1.5 rounded-lg text-[11px]">
                          <span className="font-semibold">
                            {VEHICLE_IMAGE_CATEGORIES.find(
                              (c) => c.value === normalizeVehicleImageCategory(selectedImage.category)
                            )?.label || 'Dettaglio'}
                          </span>
                          {selectedImage.caption && (
                            <span className="truncate max-w-[60%] text-[#CDE0DC]">
                              {selectedImage.caption}
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="md:col-span-5 grid grid-cols-3 gap-2 content-start">
                      {images.map((img) => (
                        <button
                          key={img.id}
                          type="button"
                          onClick={() => setSelectedImage(img)}
                          className={`relative h-16 rounded-lg overflow-hidden border cursor-pointer ${
                            selectedImage?.id === img.id
                              ? 'border-[#074E44] ring-2 ring-[#074E44]/30'
                              : 'border-[#DCE4E2]'
                          }`}
                        >
                          <img src={img.url} alt="" className="w-full h-full object-cover" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Dati Pubblici Shop vs Dati Riservati */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-white border border-[#DCE4E2] rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between border-b border-[#EEF2F1] pb-2">
                    <span className="font-bold text-[#074E44] flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4" />
                      <span>Dati Esposti su Autopia Shop</span>
                    </span>
                    <StatusBadge tone="success">Senza targa / VIN</StatusBadge>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 text-[11px]">
                    <div>
                      <span className="text-[#5C6B68] block">Motorizzazione</span>
                      <span className="font-mono font-semibold text-[#131C1B]">
                        {safeShopPreview.engine || '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#5C6B68] block">Cilindrata</span>
                      <span className="font-semibold text-[#131C1B]">
                        {safeShopPreview.displacement || '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#5C6B68] block">Alimentazione</span>
                      <span className="font-semibold text-[#131C1B]">
                        {safeShopPreview.fuel_type || '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#5C6B68] block">Potenza / Cambio</span>
                      <span className="font-semibold text-[#131C1B]">
                        {safeShopPreview.power || '—'}{' '}
                        {safeShopPreview.transmission ? `· ${safeShopPreview.transmission}` : ''}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#5C6B68] block">Chilometraggio</span>
                      <span className="font-mono font-semibold text-[#131C1B]">
                        {mileage !== null ? `${mileage.toLocaleString('it-IT')} km` : '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#5C6B68] block">Colore / Carrozzeria</span>
                      <span className="font-semibold text-[#131C1B]">
                        {safeShopPreview.color || '—'}{' '}
                        {safeShopPreview.body_style ? `· ${safeShopPreview.body_style}` : ''}
                      </span>
                    </div>
                  </div>

                  {safeShopPreview.public_description && (
                    <div className="pt-2 border-t border-[#EEF2F1]">
                      <span className="text-[11px] font-semibold text-[#334441] block mb-1">
                        Descrizione pubblica clienti
                      </span>
                      <p className="text-[11px] text-[#455451] bg-[#F7FAF9] p-2.5 rounded-lg border border-[#E2E8E7] whitespace-pre-line">
                        {safeShopPreview.public_description}
                      </p>
                    </div>
                  )}
                </div>

                {/* Dati Riservati Interni */}
                <div className="bg-[#FAFBFB] border border-[#DCE4E2] rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between border-b border-[#EEF2F1] pb-2">
                    <span className="font-bold text-[#131C1B] flex items-center gap-1.5">
                      <Lock className="w-4 h-4 text-amber-700" />
                      <span>Dati Riservati Interni (Solo Sede)</span>
                    </span>
                    <StatusBadge tone="neutral">Mai su Shop</StatusBadge>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 text-[11px]">
                    <div>
                      <span className="text-[#5C6B68] block">Targa</span>
                      <span className="font-mono font-bold text-[#074E44]">
                        {currentVehicle.plate || 'Non inserita'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#5C6B68] block">Telaio VIN</span>
                      <span className="font-mono text-[#131C1B] break-all">
                        {currentVehicle.vin || 'Non inserito'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-[#074E44]" />
                      <div>
                        <span className="text-[#5C6B68] block">Ingresso</span>
                        <span className="font-semibold text-[#131C1B]">
                          {currentVehicle.arrival_date
                            ? new Date(currentVehicle.arrival_date).toLocaleDateString('it-IT')
                            : '—'}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-[#074E44]" />
                      <div>
                        <span className="text-[#5C6B68] block">Piazzale</span>
                        <span className="font-semibold text-[#131C1B]">
                          {currentVehicle.location || 'Non assegnato'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Catalogo collegato */}
                  <div className="pt-2 border-t border-[#E2E8E7] text-[11px]">
                    <span className="font-semibold text-[#334441] flex items-center gap-1 mb-1">
                      <DatabaseIcon className="w-3.5 h-3.5 text-[#074E44]" />
                      <span>Riferimento Catalogo Centrale</span>
                    </span>
                    {isLoadingCatalog ? (
                      <span className="text-[#5C6B68]">Verifica...</span>
                    ) : catalogVehicle ? (
                      <span className="text-[#074E44] font-medium">
                        {catalogVehicle.make} {catalogVehicle.model} {catalogVehicle.version || ''} (ID{' '}
                        {catalogVehicle.id.slice(0, 8)})
                      </span>
                    ) : (
                      <span className="text-[#5C6B68]">Scheda registrata manualmente senza blocco catalogo</span>
                    )}
                  </div>

                  {currentVehicle.notes && (
                    <div className="pt-2 border-t border-[#E2E8E7]">
                      <span className="text-[11px] font-semibold text-[#334441] block mb-1">
                        Note operative interne
                      </span>
                      <p className="text-[11px] text-[#455451] bg-white p-2.5 rounded-lg border border-[#E2E8E7]">
                        {currentVehicle.notes}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: RICAMBI ASSOCIATI & DA CATALOGARE */}
          {activeTab === 'parts' && (
            <div className="space-y-5">
              {/* Riepilogo numerico */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-[#F7FAF9] border border-[#DCE4E2] rounded-xl p-3">
                  <div className="text-[11px] font-semibold text-[#566663]">Ricambi estratti</div>
                  <div className="text-xl font-extrabold font-mono text-[#131C1B] mt-1">
                    {partsSummary.totalExtracted}
                  </div>
                </div>
                <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3">
                  <div className="text-[11px] font-semibold text-emerald-800">Pubblicati online</div>
                  <div className="text-xl font-extrabold font-mono text-emerald-700 mt-1">
                    {partsSummary.publishedOnline}
                  </div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <div className="text-[11px] font-semibold text-slate-700">Venduti</div>
                  <div className="text-xl font-extrabold font-mono text-slate-900 mt-1">
                    {partsSummary.soldCount}
                  </div>
                </div>
                <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-3">
                  <div className="text-[11px] font-semibold text-amber-800">Bozze / Riservati</div>
                  <div className="text-xl font-extrabold font-mono text-amber-700 mt-1">
                    {partsSummary.draftCount + partsSummary.reservedCount}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-bold text-[#131C1B]">
                  Ricambi già estratti da questo esemplare
                </h3>
                <div className="flex items-center gap-2">
                  {onAddSinglePart && (
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => {
                        onClose();
                        onAddSinglePart(currentVehicle);
                      }}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Aggiungi singolo ricambio</span>
                    </Button>
                  )}
                  {onExtractParts && (
                    <Button
                      variant="primary"
                      size="xs"
                      onClick={() => {
                        onClose();
                        onExtractParts(currentVehicle);
                      }}
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Estrai ricambi in blocco</span>
                    </Button>
                  )}
                </div>
              </div>

              {isLoadingParts ? (
                <div className="py-6 flex items-center justify-center gap-2 text-[#5C6B68]">
                  <Loader2 className="w-4 h-4 animate-spin text-[#074E44]" />
                  <span>Caricamento ricambi collegati...</span>
                </div>
              ) : partsSummary.items.length === 0 ? (
                <div className="p-4 bg-[#FAFBFB] border border-dashed border-[#CEDAD7] rounded-xl text-center text-[#5C6B68]">
                  Nessun ricambio singolo ancora estratto da questo veicolo. Il veicolo può comunque restare pubblicato come fonte di ricambi su richiesta.
                </div>
              ) : (
                <div className="border border-[#DCE4E2] rounded-xl overflow-hidden">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="bg-[#F4F7F6] border-b border-[#DCE4E2] text-[10.5px] font-bold text-[#52625F] uppercase">
                        <th className="py-2.5 px-3">Ricambio</th>
                        <th className="py-2.5 px-3">OEM / Codice</th>
                        <th className="py-2.5 px-3">Prezzo</th>
                        <th className="py-2.5 px-3">Q.tà / Venduti</th>
                        <th className="py-2.5 px-3">Stato</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EEF2F1]">
                      {partsSummary.items.map((item) => (
                        <tr key={item.id} className="hover:bg-[#F7FAF9]">
                          <td className="py-2.5 px-3 font-semibold text-[#131C1B]">{item.title}</td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-[#5C6B68]">
                            {item.oem_code || item.internal_code || '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums font-bold text-[#074E44]">
                            {item.price > 0 ? `€ ${Number(item.price).toFixed(2)}` : 'Bozza'}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums">
                            {item.quantity} disp. / {item.sold_quantity} vend.
                          </td>
                          <td className="py-2.5 px-3">
                            <StatusBadge
                              tone={
                                item.status === 'available'
                                  ? 'success'
                                  : item.status === 'sold'
                                  ? 'neutral'
                                  : item.status === 'reserved'
                                  ? 'warning'
                                  : 'danger'
                              }
                            >
                              {item.status === 'available'
                                ? 'Online'
                                : item.status === 'sold'
                                ? 'Venduto'
                                : item.status === 'reserved'
                                ? 'Riservato'
                                : 'Bozza offline'}
                            </StatusBadge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Componenti ancora da catalogare */}
              <div className="bg-[#FAFBFB] border border-[#DCE4E2] rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-bold text-[#131C1B]">
                    <ClipboardList className="w-4 h-4 text-[#074E44]" />
                    <span>Componenti ancora da catalogare (Checklist operativa)</span>
                  </div>
                  <StatusBadge tone="neutral">Promemoria interno · Non esposto su Shop</StatusBadge>
                </div>

                <AlertBanner tone="info">
                  Questa lista serve solo come promemoria interno per il demolitore e{' '}
                  <strong>non crea annunci automatici né dichiara questi componenti disponibili</strong> ai clienti su Autopia Shop.
                </AlertBanner>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-h-60 overflow-y-auto pr-1">
                  {uncataloguedGroups.map((grp) => (
                    <div
                      key={grp.categoryId}
                      className="bg-white border border-[#E2E8E7] rounded-lg p-3 space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-[11px] font-bold text-[#074E44]">
                        <span>{grp.categoryName}</span>
                        <span className="text-[#5C6B68] font-mono">
                          {grp.remainingItems.length} da catalogare
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {grp.remainingItems.slice(0, 6).map((rem) => (
                          <button
                            key={rem.id}
                            type="button"
                            onClick={() => {
                              if (onAddSinglePart) {
                                onClose();
                                onAddSinglePart(currentVehicle, rem.name);
                              }
                            }}
                            title="Cataloga manualmente questo componente"
                            className="px-2 py-0.5 rounded bg-[#F4F7F6] hover:bg-[#EAF3F1] border border-[#DCE4E2] text-[11px] text-[#334441] hover:text-[#074E44] cursor-pointer"
                          >
                            + {rem.name}
                          </button>
                        ))}
                        {grp.remainingItems.length > 6 && (
                          <span className="text-[10px] text-[#667774] self-center">
                            +{grp.remainingItems.length - 6} altri
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: RICHIESTE CLIENTI SUL VEICOLO */}
          {activeTab === 'inquiries' && (
            <div className="space-y-3">
              {inquiriesSchemaMissing ? (
                <AlertBanner tone="info">
                  Esegui la migrazione SQL <span className="font-mono">donor_vehicles_migration.sql</span> su Supabase per attivare la ricezione delle richieste clienti sui veicoli completi.
                </AlertBanner>
              ) : isLoadingInquiries ? (
                <div className="py-6 flex items-center justify-center gap-2 text-[#5C6B68]">
                  <Loader2 className="w-4 h-4 animate-spin text-[#074E44]" />
                  <span>Caricamento richieste clienti...</span>
                </div>
              ) : inquiries.length === 0 ? (
                <div className="p-6 bg-[#FAFBFB] border border-dashed border-[#CEDAD7] rounded-xl text-center text-[#5C6B68]">
                  Nessuna richiesta inviata dai clienti per questo veicolo su Autopia Shop.
                </div>
              ) : (
                inquiries.map((inq) => {
                  const st = normalizeInquiryStatus(inq.status);
                  const meta =
                    VEHICLE_INQUIRY_STATUS_OPTIONS.find((s) => s.value === st) ||
                    VEHICLE_INQUIRY_STATUS_OPTIONS[0];
                  return (
                    <div
                      key={inq.id}
                      className="bg-[#FAFBFB] border border-[#DCE4E2] rounded-xl p-3.5 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                          <span className="font-bold text-[#131C1B]">
                            {inq.part_name}
                            {inq.part_position ? ` (${inq.part_position})` : ''}
                          </span>
                        </div>
                        <span className="text-[11px] font-mono text-[#667774]">
                          {new Date(inq.created_at).toLocaleDateString('it-IT')}
                        </span>
                      </div>

                      {inq.additional_notes && (
                        <p className="text-[11px] text-[#374845]">{inq.additional_notes}</p>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#455451]">
                        <span>
                          {inq.customer_name} · <span className="font-mono">{inq.customer_email}</span>
                          {inq.customer_phone ? ` · ${inq.customer_phone}` : ''}
                        </span>
                        <div className="flex items-center gap-2">
                          <Button
                            size="xs"
                            variant="secondary"
                            onClick={() => {
                              setReplyTargetId(replyTargetId === inq.id ? null : inq.id);
                              setReplyText(inq.seller_response || '');
                            }}
                          >
                            Rispondi
                          </Button>
                          {onAddSinglePart && (
                            <Button
                              size="xs"
                              variant="primary"
                              onClick={() => {
                                onClose();
                                onAddSinglePart(currentVehicle, inq.part_name);
                              }}
                            >
                              Cataloga pezzo
                            </Button>
                          )}
                        </div>
                      </div>

                      {replyTargetId === inq.id && (
                        <div className="pt-2 space-y-2 border-t border-[#E2E8E7]">
                          <textarea
                            rows={2}
                            value={replyText}
                            onChange={(e) => setReplyText(e.target.value)}
                            placeholder="Esito verifica e disponibilità..."
                            className={uiClasses.textarea}
                          />
                          <div className="flex justify-end gap-2">
                            <Button size="xs" variant="ghost" onClick={() => setReplyTargetId(null)}>
                              Annulla
                            </Button>
                            <Button
                              size="xs"
                              variant="primary"
                              disabled={!replyText.trim()}
                              onClick={() => handleSaveInquiryReply(inq)}
                            >
                              Invia risposta
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 bg-[#FAFBFB] border-t border-[#E2E8E7] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onDelete(currentVehicle)}
            className="text-red-600 hover:bg-red-50 hover:text-red-700"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Elimina scheda</span>
          </Button>

          <div className="flex items-center gap-2">
            {onExtractParts && (
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  onClose();
                  onExtractParts(currentVehicle);
                }}
              >
                <Package className="w-3.5 h-3.5" />
                <span>Estrai ricambi</span>
              </Button>
            )}

            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                onClose();
                onEdit(currentVehicle);
              }}
            >
              <Edit2 className="w-3.5 h-3.5" />
              <span>Modifica scheda</span>
            </Button>

            <Button variant="secondary" size="sm" onClick={onClose}>
              Chiudi
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};

import React, { useState, useMemo } from 'react';
import {
  MessageSquare,
  Search,
  RefreshCw,
  Car,
  Mail,
  Phone,
  Clock,
  Send,
  PackagePlus,
  ExternalLink,
  X,
} from 'lucide-react';
import type {
  EnrichedVehiclePartInquiry,
  SellerVehicle,
  VehiclePartInquiryStatus,
} from '../../types/vehicles';
import {
  VEHICLE_INQUIRY_STATUS_OPTIONS,
  getVehicleInternalCode,
} from '../../types/vehicles';
import {
  normalizeInquiryStatus,
  updateVehicleInquiryStatus,
} from '../../services/vehicleInquiriesService';
import {
  AlertBanner,
  Button,
  EmptyState,
  LoadingState,
  StatusBadge,
  uiClasses,
} from '../ui/DesignSystem';

interface VehicleInquiriesTabProps {
  sellerId: string;
  inquiries: EnrichedVehiclePartInquiry[];
  isLoading: boolean;
  schemaMissing: boolean;
  schemaMissingReason?: string | null;
  error: string | null;
  onRefresh: () => void;
  onOpenVehicle?: (vehicleId: string) => void;
  onCreatePartDraftFromInquiry?: (inquiry: EnrichedVehiclePartInquiry) => void;
  vehiclesIndex?: SellerVehicle[];
}

export const VehicleInquiriesTab: React.FC<VehicleInquiriesTabProps> = ({
  sellerId,
  inquiries,
  isLoading,
  schemaMissing,
  schemaMissingReason,
  error,
  onRefresh,
  onOpenVehicle,
  onCreatePartDraftFromInquiry,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<VehiclePartInquiryStatus | 'all'>('all');
  const [activeReplyId, setActiveReplyId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [replyTargetStatus, setReplyTargetStatus] = useState<VehiclePartInquiryStatus>('risposta_inviata');
  const [isUpdatingId, setIsUpdatingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const filteredInquiries = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return inquiries.filter((inq) => {
      if (statusFilter !== 'all' && normalizeInquiryStatus(inq.status) !== statusFilter) {
        return false;
      }
      if (!q) return true;
      const v = inq.vehicle;
      return (
        inq.part_name.toLowerCase().includes(q) ||
        inq.customer_name.toLowerCase().includes(q) ||
        inq.customer_email.toLowerCase().includes(q) ||
        (inq.part_position && inq.part_position.toLowerCase().includes(q)) ||
        (inq.additional_notes && inq.additional_notes.toLowerCase().includes(q)) ||
        (inq.vehicle_make && `${inq.vehicle_make} ${inq.vehicle_model || ''}`.toLowerCase().includes(q)) ||
        (v && `${v.make} ${v.model} ${v.internal_code || ''}`.toLowerCase().includes(q))
      );
    });
  }, [inquiries, statusFilter, searchTerm]);

  const handleQuickStatusChange = async (
    inq: EnrichedVehiclePartInquiry,
    nextStatus: VehiclePartInquiryStatus
  ) => {
    setIsUpdatingId(inq.id);
    setActionError(null);
    setActionSuccess(null);

    const res = await updateVehicleInquiryStatus({
      sellerId,
      inquiryId: inq.id,
      status: nextStatus,
      expectedVersion: inq.version_num,
    });

    setIsUpdatingId(null);
    if (res.error) {
      setActionError(res.error);
      if (res.conflictDetected) onRefresh();
      return;
    }

    setActionSuccess('Stato richiesta aggiornato e sincronizzato con Autopia Shop.');
    onRefresh();
  };

  const handleSendResponse = async (inq: EnrichedVehiclePartInquiry) => {
    setIsUpdatingId(inq.id);
    setActionError(null);
    setActionSuccess(null);

    const vehicleLabel = inq.vehicle
      ? `${inq.vehicle.make} ${inq.vehicle.model}${inq.vehicle.year ? ` (${inq.vehicle.year})` : ''}`
      : inq.vehicle_make
      ? `${inq.vehicle_make} ${inq.vehicle_model || ''}`
      : undefined;

    const res = await updateVehicleInquiryStatus({
      sellerId,
      inquiryId: inq.id,
      status: replyTargetStatus,
      sellerResponse: replyDraft,
      expectedVersion: inq.version_num,
      notifyBuyerId: inq.buyer_id,
      vehicleLabel,
      requestedPartName: inq.part_name,
    });

    setIsUpdatingId(null);
    if (res.error) {
      setActionError(res.error);
      if (res.conflictDetected) onRefresh();
      return;
    }

    setActiveReplyId(null);
    setReplyDraft('');
    setActionSuccess('Risposta registrata. Nessun componente è stato pubblicato automaticamente senza verifica fisica.');
    onRefresh();
  };

  if (schemaMissing) {
    return (
      <AlertBanner
        tone="info"
        title="Tabella richieste veicoli completi in attesa di attivazione SQL"
        action={
          <Button size="xs" variant="secondary" onClick={onRefresh} loading={isLoading}>
            Verifica ora
          </Button>
        }
      >
        <div className="space-y-1.5">
          <p>
            Per ricevere e gestire le richieste ricambi inviate dai clienti sui veicoli completi pubblicati su Autopia Shop, esegui la versione aggiornata dello script{' '}
            <span className="font-mono font-semibold">donor_vehicles_migration.sql</span> nel progetto Supabase e poi clicca su &ldquo;Verifica ora&rdquo;.
          </p>
          {schemaMissingReason && (
            <p className="text-[11px] font-mono opacity-80">
              Dettaglio rilevato: {schemaMissingReason}
            </p>
          )}
        </div>
      </AlertBanner>
    );
  }

  return (
    <div className="space-y-4">
      {actionError && (
        <AlertBanner tone="danger" onDismiss={() => setActionError(null)}>
          {actionError}
        </AlertBanner>
      )}
      {actionSuccess && (
        <AlertBanner tone="success" onDismiss={() => setActionSuccess(null)}>
          {actionSuccess}
        </AlertBanner>
      )}

      {/* Filtri */}
      <div className={`${uiClasses.card} p-3.5`}>
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
          <div className="md:col-span-6 relative">
            <Search className="w-4 h-4 text-[#7B8B88] absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Cerca per ricambio richiesto, cliente, email o veicolo..."
              className={`${uiClasses.input} pl-9 pr-8`}
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-[#7B8B88] hover:text-[#1A2322] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="md:col-span-4">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as VehiclePartInquiryStatus | 'all')}
              className={uiClasses.select}
            >
              <option value="all">Tutti gli stati richiesta ({inquiries.length})</option>
              {VEHICLE_INQUIRY_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2 flex justify-end">
            <Button variant="secondary" size="sm" onClick={onRefresh} disabled={isLoading} className="w-full">
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin text-[#074E44]' : ''}`} />
              <span>Aggiorna</span>
            </Button>
          </div>
        </div>
      </div>

      {/* Lista richieste */}
      <div className={`${uiClasses.tableWrapper} p-4`}>
        {error && (
          <AlertBanner tone="danger" title="Errore caricamento richieste">
            {error}
          </AlertBanner>
        )}

        {isLoading && <LoadingState message="Caricamento richieste clienti sui veicoli..." />}

        {!isLoading && !error && filteredInquiries.length === 0 && (
          <EmptyState
            icon={<MessageSquare className="w-5 h-5" />}
            title={
              inquiries.length === 0
                ? 'Nessuna richiesta ricevuta dai veicoli completi'
                : 'Nessuna richiesta corrisponde ai filtri'
            }
            description="Quando un cliente su Autopia Shop richiede la disponibilità di un componente da un veicolo pubblicato, la richiesta comparirà qui in tempo reale."
          />
        )}

        {!isLoading && !error && filteredInquiries.length > 0 && (
          <div className="space-y-3">
            {filteredInquiries.map((inq) => {
              const normStatus = normalizeInquiryStatus(inq.status);
              const meta =
                VEHICLE_INQUIRY_STATUS_OPTIONS.find((s) => s.value === normStatus) ||
                VEHICLE_INQUIRY_STATUS_OPTIONS[0];
              const isReplying = activeReplyId === inq.id;
              const isBusy = isUpdatingId === inq.id;

              return (
                <div
                  key={inq.id}
                  className="bg-[#FAFBFB] border border-[#DCE4E2] rounded-xl p-4 space-y-3"
                >
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                        <span className="text-sm font-bold text-[#131C1B]">
                          {inq.part_name}
                          {inq.part_position ? ` · ${inq.part_position}` : ''}
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-[#667774] inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {new Date(inq.created_at).toLocaleString('it-IT', {
                            day: '2-digit',
                            month: '2-digit',
                            year: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>

                      {inq.additional_notes && (
                        <p className="text-xs text-[#374845] bg-white border border-[#E2E8E7] rounded-lg p-2.5 leading-relaxed">
                          &ldquo;{inq.additional_notes}&rdquo;
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#455451]">
                        <span className="font-semibold text-[#131C1B]">
                          Cliente: {inq.customer_name}
                        </span>
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Mail className="w-3 h-3 text-[#074E44]" />
                          {inq.customer_email}
                        </span>
                        {inq.customer_phone && (
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Phone className="w-3 h-3 text-[#074E44]" />
                            {inq.customer_phone}
                          </span>
                        )}
                      </div>

                      {(inq.vehicle || inq.vehicle_make) && (
                        <div className="pt-1 flex flex-wrap items-center gap-2 text-[11px]">
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#EAF3F1] border border-[#C6DFDA] text-[#074E44] font-semibold">
                            <Car className="w-3.5 h-3.5" />
                            <span>
                              {inq.vehicle?.make || inq.vehicle_make}{' '}
                              {inq.vehicle?.model || inq.vehicle_model}{' '}
                              {inq.vehicle?.year || inq.vehicle_year
                                ? `(${inq.vehicle?.year || inq.vehicle_year})`
                                : ''}
                            </span>
                            {inq.vehicle && (
                              <span className="font-mono opacity-80">
                                · {getVehicleInternalCode(inq.vehicle)}
                              </span>
                            )}
                          </span>

                          {onOpenVehicle && (
                            <button
                              type="button"
                              onClick={() => onOpenVehicle(inq.seller_vehicle_id)}
                              className="text-[#074E44] hover:underline font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <span>Apri scheda veicolo</span>
                              <ExternalLink className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Azioni operatore */}
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <select
                        value={normStatus}
                        disabled={isBusy}
                        onChange={(e) =>
                          handleQuickStatusChange(inq, e.target.value as VehiclePartInquiryStatus)
                        }
                        className="bg-white border border-[#CFDAD7] rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[#131C1B] cursor-pointer"
                      >
                        {VEHICLE_INQUIRY_STATUS_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            Stato: {opt.label}
                          </option>
                        ))}
                      </select>

                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => {
                          if (isReplying) {
                            setActiveReplyId(null);
                          } else {
                            setActiveReplyId(inq.id);
                            setReplyDraft(inq.seller_response || '');
                            setReplyTargetStatus(
                              normStatus === 'chiusa' ? 'chiusa' : 'risposta_inviata'
                            );
                          }
                        }}
                      >
                        <Send className="w-3 h-3" />
                        <span>{inq.seller_response ? 'Modifica risposta' : 'Rispondi'}</span>
                      </Button>

                      {onCreatePartDraftFromInquiry && (
                        <Button
                          variant="primary"
                          size="xs"
                          onClick={() => onCreatePartDraftFromInquiry(inq)}
                          title="Apri scheda inserimento ricambio pre-collegata a questo veicolo"
                        >
                          <PackagePlus className="w-3.5 h-3.5" />
                          <span>Cataloga ricambio</span>
                        </Button>
                      )}
                    </div>
                  </div>

                  {inq.seller_response && !isReplying && (
                    <div className="bg-emerald-50/70 border border-emerald-200 rounded-lg p-3 text-xs text-emerald-950 space-y-1">
                      <div className="font-bold text-[11px] uppercase tracking-wider text-emerald-800">
                        Risposta registrata dal demolitore
                      </div>
                      <p className="leading-relaxed">{inq.seller_response}</p>
                    </div>
                  )}

                  {isReplying && (
                    <div className="bg-white border border-[#C6DFDA] rounded-xl p-3 space-y-2.5">
                      <label className={uiClasses.label}>
                        Esito verifica fisica / Risposta per il cliente
                      </label>
                      <textarea
                        rows={3}
                        value={replyDraft}
                        onChange={(e) => setReplyDraft(e.target.value)}
                        placeholder="Es. Componente verificato integro sul veicolo, disponibile su richiesta a € 140 + spedizione..."
                        className={uiClasses.textarea}
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs">
                          <span className="text-[#5C6B68] font-medium">Imposta stato:</span>
                          <select
                            value={replyTargetStatus}
                            onChange={(e) =>
                              setReplyTargetStatus(e.target.value as VehiclePartInquiryStatus)
                            }
                            className="bg-[#F7FAF9] border border-[#CFDAD7] rounded-md px-2 py-1 text-xs font-semibold"
                          >
                            <option value="in_gestione">In gestione</option>
                            <option value="risposta_inviata">Risposta inviata</option>
                            <option value="chiusa">Chiusa</option>
                          </select>
                        </div>

                        <div className="flex items-center gap-2">
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => setActiveReplyId(null)}
                            disabled={isBusy}
                          >
                            Annulla
                          </Button>
                          <Button
                            variant="primary"
                            size="xs"
                            loading={isBusy}
                            disabled={!replyDraft.trim()}
                            onClick={() => handleSendResponse(inq)}
                          >
                            <Send className="w-3 h-3" />
                            <span>Salva risposta</span>
                          </Button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

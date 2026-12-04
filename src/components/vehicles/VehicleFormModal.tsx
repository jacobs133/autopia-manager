import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  X,
  Car,
  Save,
  Loader2,
  Calendar,
  MapPin,
  Tag,
  FileText,
  Search,
  CheckCircle2,
  ChevronRight,
  Database as DatabaseIcon,
  RefreshCw,
  Layers,
  Sparkles,
  Store,
  ShieldAlert,
  Camera,
  Lock,
  Wand2,
} from 'lucide-react';
import type {
  SellerVehicle,
  SellerVehicleImage,
  CatalogVehicle,
  CatalogMakeInfo,
  ShopVehicleStatus,
} from '../../types/vehicles';
import {
  VEHICLE_STATUS_OPTIONS,
  LEGACY_VEHICLE_STATUS_META,
  SHOP_VEHICLE_STATUS_OPTIONS,
  FUEL_TYPE_OPTIONS,
  TRANSMISSION_OPTIONS,
  BODY_STYLE_OPTIONS,
  extractVehicleMileage,
  getVehicleInternalCode,
  normalizeShopVehicleStatus,
} from '../../types/vehicles';
import {
  createSellerVehicle,
  updateSellerVehicle,
  generateInternalVehicleCode,
  generatePublicVehicleDescription,
  fetchCatalogVehicleById,
  searchCatalogVehicles,
  fetchCatalogMakes,
  fetchCatalogModels,
  fetchCatalogGenerations,
  fetchCatalogVariants,
} from '../../services/vehiclesService';
import {
  fetchVehicleImages,
  uploadVehiclePhoto,
  addVehiclePhotoByUrl,
} from '../../services/vehicleMediaService';
import { VehicleGalleryEditor, type StagedVehiclePhoto } from './VehicleGalleryEditor';
import { AlertBanner, Button, StatusBadge, uiClasses } from '../ui/DesignSystem';

interface VehicleFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (savedVehicle: SellerVehicle, andOpenPartsExtractor?: boolean) => void;
  sellerId: string;
  vehicleToEdit?: SellerVehicle | null;
  initialCatalogVehicle?: CatalogVehicle | null;
}

type ModalSectionTab = 'identity' | 'specs' | 'media';

export const VehicleFormModal: React.FC<VehicleFormModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  sellerId,
  vehicleToEdit,
  initialCatalogVehicle,
}) => {
  const isEditing = Boolean(vehicleToEdit);
  const [activeTab, setActiveTab] = useState<ModalSectionTab>('identity');

  // Collegamento opzionale al catalogo centrale
  const [entryMode, setEntryMode] = useState<'catalog' | 'manual'>('catalog');
  const [selectedCatalogVehicle, setSelectedCatalogVehicle] = useState<CatalogVehicle | null>(null);
  const [isLoadingCatalogItem, setIsLoadingCatalogItem] = useState(false);
  const [catalogLoadError, setCatalogLoadError] = useState<string | null>(null);
  const [selectionMode, setSelectionMode] = useState<'quick' | 'cascade'>('quick');

  const [quickSearchTerm, setQuickSearchTerm] = useState('');
  const [quickSearchResults, setQuickSearchResults] = useState<CatalogVehicle[]>([]);
  const [isSearchingQuick, setIsSearchingQuick] = useState(false);
  const [quickSearchError, setQuickSearchError] = useState<string | null>(null);
  const [hasSearchedQuick, setHasSearchedQuick] = useState(false);
  const searchTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const [availableMakes, setAvailableMakes] = useState<string[]>([]);
  const [makeDetails, setMakeDetails] = useState<CatalogMakeInfo[]>([]);
  const [isLoadingMakes, setIsLoadingMakes] = useState(false);
  const [selectedMake, setSelectedMake] = useState<string>('');
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [isLoadingModels, setIsLoadingModels] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [availableGenerations, setAvailableGenerations] = useState<string[]>([]);
  const [isLoadingGenerations, setIsLoadingGenerations] = useState(false);
  const [selectedGeneration, setSelectedGeneration] = useState<string>('');
  const [availableVariants, setAvailableVariants] = useState<CatalogVehicle[]>([]);
  const [variantFilterTerm, setVariantFilterTerm] = useState<string>('');
  const [isLoadingVariants, setIsLoadingVariants] = useState(false);
  const [cascadeError, setCascadeError] = useState<string | null>(null);

  // Campi tecnici e identificativi del veicolo fisico
  const [internalCode, setInternalCode] = useState('');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [version, setVersion] = useState('');
  const [generation, setGeneration] = useState('');
  const [year, setYear] = useState<string>('');
  const [engine, setEngine] = useState('');
  const [displacement, setDisplacement] = useState('');
  const [fuelType, setFuelType] = useState('');
  const [power, setPower] = useState('');
  const [transmission, setTransmission] = useState('');
  const [bodyStyle, setBodyStyle] = useState('');
  const [mileage, setMileage] = useState('');
  const [color, setColor] = useState('');

  // Campi riservati interni (mai pubblicati su Shop)
  const [plate, setPlate] = useState('');
  const [vin, setVin] = useState('');
  const [arrivalDate, setArrivalDate] = useState(new Date().toISOString().split('T')[0]);
  const [location, setLocation] = useState('');
  const [status, setStatus] = useState('in_lavorazione');
  const [notes, setNotes] = useState('');

  // Campi vetrina pubblica Autopia Shop
  const [shopStatus, setShopStatus] = useState<ShopVehicleStatus>('draft');
  const [publicDescription, setPublicDescription] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');

  // Galleria multi-foto
  const [persistedImages, setPersistedImages] = useState<SellerVehicleImage[]>([]);
  const [stagedPhotos, setStagedPhotos] = useState<StagedVehiclePhoto[]>([]);

  // Conflitti & salvataggio
  const [loadedUpdatedAt, setLoadedUpdatedAt] = useState<string | null>(null);
  const [loadedVersionNum, setLoadedVersionNum] = useState<number | null>(null);
  const [conflictRemote, setConflictRemote] = useState<SellerVehicle | null>(null);
  const [confirmYearMismatch, setConfirmYearMismatch] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const populateFieldsFromVehicle = useCallback((v: SellerVehicle) => {
    setInternalCode(getVehicleInternalCode(v));
    setMake(v.make || '');
    setModel(v.model || '');
    setVersion(v.version || '');
    setGeneration(v.generation || '');
    setYear(v.year ? String(v.year) : '');
    setEngine(v.engine || '');
    setDisplacement(v.displacement || '');
    setFuelType(v.fuel_type || '');
    setPower(v.power || '');
    setTransmission(v.transmission || '');
    setBodyStyle(v.body_style || '');
    const kmVal = extractVehicleMileage(v);
    setMileage(kmVal !== null ? String(kmVal) : '');
    setColor(v.color || '');
    setPlate(v.plate || '');
    setVin(v.vin || '');
    setArrivalDate(v.arrival_date || new Date().toISOString().split('T')[0]);
    setLocation(v.location || '');
    setStatus(v.status || 'in_lavorazione');
    setNotes(v.notes || '');
    setShopStatus(normalizeShopVehicleStatus(v.shop_status, v.status));
    setPublicDescription(v.public_description || v.description || '');
    setPhotoUrl(v.photo_url || '');
    setLoadedUpdatedAt(v.updated_at || null);
    setLoadedVersionNum(typeof v.version_num === 'number' ? v.version_num : null);
  }, []);

  useEffect(() => {
    if (!isOpen) return;

    setActiveTab('identity');
    setFormError(null);
    setCatalogLoadError(null);
    setConflictRemote(null);
    setConfirmYearMismatch(false);
    setVariantFilterTerm('');
    setStagedPhotos([]);
    setPersistedImages([]);

    if (vehicleToEdit) {
      populateFieldsFromVehicle(vehicleToEdit);
      setEntryMode(vehicleToEdit.catalog_vehicle_id ? 'catalog' : 'manual');

      fetchVehicleImages(vehicleToEdit.id, vehicleToEdit.photo_url, sellerId).then((res) => {
        if (res.data) setPersistedImages(res.data);
      });

      if (vehicleToEdit.catalog_vehicle_id) {
        setIsLoadingCatalogItem(true);
        fetchCatalogVehicleById(vehicleToEdit.catalog_vehicle_id)
          .then((res) => {
            if (res.error) {
              setCatalogLoadError(res.error);
              setSelectedCatalogVehicle(null);
            } else if (res.data) {
              setSelectedCatalogVehicle(res.data);
            } else {
              setCatalogLoadError('Record catalogo non trovato; i dati tecnici salvati restano modificabili manualmente.');
              setSelectedCatalogVehicle(null);
            }
          })
          .finally(() => setIsLoadingCatalogItem(false));
      } else {
        setSelectedCatalogVehicle(null);
      }
    } else if (initialCatalogVehicle) {
      setEntryMode('catalog');
      setSelectedCatalogVehicle(initialCatalogVehicle);
      setInternalCode(generateInternalVehicleCode());
      setMake(initialCatalogVehicle.make);
      setModel(initialCatalogVehicle.model);
      setVersion(initialCatalogVehicle.version || '');
      setGeneration(initialCatalogVehicle.generation || '');
      setYear(String(initialCatalogVehicle.year_from || new Date().getFullYear()));
      setEngine(initialCatalogVehicle.engine || '');
      setDisplacement('');
      setFuelType(initialCatalogVehicle.fuel_type || '');
      setPower(initialCatalogVehicle.power || '');
      setTransmission(initialCatalogVehicle.transmission || '');
      setBodyStyle(initialCatalogVehicle.body_style || '');
      setMileage('');
      setColor('');
      setPlate('');
      setVin('');
      setArrivalDate(new Date().toISOString().split('T')[0]);
      setLocation('');
      setStatus('in_lavorazione');
      setNotes('');
      setShopStatus('draft');
      setPublicDescription('');
      setPhotoUrl('');
      setLoadedUpdatedAt(null);
      setLoadedVersionNum(null);
    } else {
      setEntryMode('catalog');
      setSelectedCatalogVehicle(null);
      setInternalCode(generateInternalVehicleCode());
      setMake('');
      setModel('');
      setVersion('');
      setGeneration('');
      setYear('');
      setEngine('');
      setDisplacement('');
      setFuelType('');
      setPower('');
      setTransmission('');
      setBodyStyle('');
      setMileage('');
      setColor('');
      setPlate('');
      setVin('');
      setArrivalDate(new Date().toISOString().split('T')[0]);
      setLocation('');
      setStatus('in_lavorazione');
      setNotes('');
      setShopStatus('draft');
      setPublicDescription('');
      setPhotoUrl('');
      setLoadedUpdatedAt(null);
      setLoadedVersionNum(null);
      setQuickSearchTerm('');
      setQuickSearchResults([]);
      setHasSearchedQuick(false);
      setSelectedMake('');
      setSelectedModel('');
      setSelectedGeneration('');
      setAvailableVariants([]);
    }
  }, [isOpen, vehicleToEdit, initialCatalogVehicle, sellerId, populateFieldsFromVehicle]);

  const handleQuickSearchChange = (value: string) => {
    setQuickSearchTerm(value);
    setQuickSearchError(null);
    if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);

    if (!value.trim()) {
      setQuickSearchResults([]);
      setHasSearchedQuick(false);
      return;
    }

    searchTimeoutRef.current = setTimeout(async () => {
      setIsSearchingQuick(true);
      setHasSearchedQuick(true);
      try {
        const res = await searchCatalogVehicles(value, 60);
        if (res.error) {
          setQuickSearchError(res.error);
          setQuickSearchResults([]);
        } else {
          setQuickSearchResults(res.data);
        }
      } finally {
        setIsSearchingQuick(false);
      }
    }, 300);
  };

  const loadMakes = useCallback(async () => {
    setIsLoadingMakes(true);
    setCascadeError(null);
    try {
      const res = await fetchCatalogMakes();
      if (res.error) {
        setCascadeError(res.error);
      } else {
        setAvailableMakes(res.data);
        setMakeDetails(res.details || []);
      }
    } finally {
      setIsLoadingMakes(false);
    }
  }, []);

  useEffect(() => {
    if (selectionMode === 'cascade' && availableMakes.length === 0 && !isLoadingMakes) {
      loadMakes();
    }
  }, [selectionMode, availableMakes.length, isLoadingMakes, loadMakes]);

  const handleMakeChange = async (m: string) => {
    setSelectedMake(m);
    setSelectedModel('');
    setSelectedGeneration('');
    setAvailableModels([]);
    setAvailableGenerations([]);
    setAvailableVariants([]);
    if (!m) return;
    setIsLoadingModels(true);
    try {
      const res = await fetchCatalogModels(m);
      if (res.error) setCascadeError(res.error);
      else setAvailableModels(res.data);
    } finally {
      setIsLoadingModels(false);
    }
  };

  const handleModelChange = async (m: string) => {
    setSelectedModel(m);
    setSelectedGeneration('');
    setAvailableGenerations([]);
    setAvailableVariants([]);
    if (!m || !selectedMake) return;
    setIsLoadingGenerations(true);
    setIsLoadingVariants(true);
    try {
      const [genRes, varRes] = await Promise.all([
        fetchCatalogGenerations(selectedMake, m),
        fetchCatalogVariants({ make: selectedMake, model: m }),
      ]);
      if (genRes.data) setAvailableGenerations(genRes.data);
      if (varRes.data) setAvailableVariants(varRes.data);
    } finally {
      setIsLoadingGenerations(false);
      setIsLoadingVariants(false);
    }
  };

  const handleGenerationChange = async (g: string) => {
    setSelectedGeneration(g);
    if (!selectedMake || !selectedModel) return;
    setIsLoadingVariants(true);
    try {
      const varRes = await fetchCatalogVariants({
        make: selectedMake,
        model: selectedModel,
        generation: g || null,
      });
      if (varRes.data) setAvailableVariants(varRes.data);
    } finally {
      setIsLoadingVariants(false);
    }
  };

  const handleSelectVariant = (variant: CatalogVehicle) => {
    setSelectedCatalogVehicle(variant);
    setMake(variant.make);
    setModel(variant.model);
    setVersion(variant.version || '');
    setGeneration(variant.generation || '');
    setEngine(variant.engine || '');
    setPower(variant.power || '');
    setFuelType(variant.fuel_type || '');
    setTransmission(variant.transmission || '');
    setBodyStyle(variant.body_style || '');
    if (!year && variant.year_from) {
      setYear(String(variant.year_from));
    }
    setFormError(null);
    setConfirmYearMismatch(false);
  };

  const handleGenerateSafeDescription = () => {
    const parsedKm = mileage.trim() ? parseInt(mileage.replace(/\D/g, ''), 10) : null;
    const generated = generatePublicVehicleDescription({
      make,
      model,
      version,
      generation,
      year: year ? Number(year) : null,
      engine,
      displacement,
      fuel_type: fuelType,
      power,
      transmission,
      body_style: bodyStyle,
      color,
      mileage: parsedKm && !Number.isNaN(parsedKm) ? parsedKm : null,
    });
    setPublicDescription(generated);
  };

  const yearNumber = year.trim() ? Number(year) : null;
  const isYearMismatch = Boolean(
    selectedCatalogVehicle &&
      yearNumber &&
      ((selectedCatalogVehicle.year_from && yearNumber < selectedCatalogVehicle.year_from) ||
        (selectedCatalogVehicle.year_to && yearNumber > selectedCatalogVehicle.year_to))
  );

  const executeSubmit = async (options?: {
    openExtractor?: boolean;
    publishImmediately?: boolean;
    forceOverwrite?: boolean;
  }) => {
    setFormError(null);

    if (!make.trim()) {
      setFormError('Inserisci almeno la marca del veicolo (o seleziona un modello dal catalogo).');
      setActiveTab('identity');
      return;
    }
    if (!model.trim()) {
      setFormError('Inserisci almeno il modello del veicolo (o seleziona un modello dal catalogo).');
      setActiveTab('identity');
      return;
    }
    if (yearNumber && (Number.isNaN(yearNumber) || yearNumber < 1950 || yearNumber > 2035)) {
      setFormError('Inserisci un anno di immatricolazione valido (tra 1950 e 2035) oppure lascia vuoto.');
      setActiveTab('specs');
      return;
    }
    if (isYearMismatch && !confirmYearMismatch) {
      setFormError(
        `L'anno inserito (${yearNumber}) differisce dall'intervallo catalogo (${selectedCatalogVehicle?.year_from || '—'}–${selectedCatalogVehicle?.year_to || 'oggi'}). Conferma la casella oppure rimuovi il collegamento catalogo se si tratta di una variante particolare.`
      );
      setActiveTab('specs');
      return;
    }

    const parsedMileage = mileage.trim() ? parseInt(mileage.replace(/\D/g, ''), 10) : null;
    const targetShopStatus: ShopVehicleStatus = options?.publishImmediately ? 'published' : shopStatus;

    let finalPublicDesc = publicDescription.trim();
    if (targetShopStatus === 'published' && !finalPublicDesc) {
      finalPublicDesc = generatePublicVehicleDescription({
        make,
        model,
        version,
        generation,
        year: yearNumber,
        engine,
        displacement,
        fuel_type: fuelType,
        power,
        transmission,
        body_style: bodyStyle,
        color,
        mileage: parsedMileage && !Number.isNaN(parsedMileage) ? parsedMileage : null,
      });
    }

    setIsSubmitting(true);
    try {
      const commonPayload = {
        internal_code: internalCode.trim() || generateInternalVehicleCode(),
        catalog_vehicle_id: selectedCatalogVehicle?.id || null,
        make: make.trim(),
        model: model.trim(),
        version: version.trim() || null,
        generation: generation.trim() || null,
        engine: engine.trim() || null,
        displacement: displacement.trim() || null,
        power: power.trim() || null,
        fuel_type: fuelType.trim() || null,
        transmission: transmission.trim() || null,
        body_style: bodyStyle.trim() || null,
        mileage: parsedMileage && !Number.isNaN(parsedMileage) ? parsedMileage : null,
        color: color.trim() || null,
        year: yearNumber,
        plate: plate.trim() ? plate.trim().toUpperCase() : null,
        vin: vin.trim() ? vin.trim().toUpperCase() : null,
        arrival_date: arrivalDate || null,
        location: location.trim() || null,
        status: status || 'in_lavorazione',
        notes: notes.trim() || null,
        description: finalPublicDesc || null,
        public_description: finalPublicDesc || null,
        shop_status: targetShopStatus,
        photo_url: photoUrl.trim() || null,
      };

      const res =
        isEditing && vehicleToEdit
          ? await updateSellerVehicle(sellerId, vehicleToEdit.id, commonPayload, {
              expectedUpdatedAt: loadedUpdatedAt,
              expectedVersion: loadedVersionNum,
              forceOverwrite: options?.forceOverwrite,
            })
          : await createSellerVehicle(sellerId, commonPayload);

      if (res.conflictDetected) {
        setConflictRemote(res.latestRemoteVehicle || null);
        setFormError(res.error || 'Conflitto di modifica rilevato.');
        setIsSubmitting(false);
        return;
      }

      if (res.error || !res.data) {
        setFormError(res.error || 'Errore durante il salvataggio del veicolo.');
        setIsSubmitting(false);
        return;
      }

      let savedVehicle = res.data;

      // Upload delle eventuali foto selezionate durante la creazione di un nuovo veicolo
      if (!isEditing && stagedPhotos.length > 0) {
        const sortedStaged = [...stagedPhotos].sort((a, b) => Number(b.isCover) - Number(a.isCover));
        for (let idx = 0; idx < sortedStaged.length; idx++) {
          const item = sortedStaged[idx];
          if (item.file) {
            const up = await uploadVehiclePhoto({
              sellerId,
              vehicleId: savedVehicle.id,
              file: item.file,
              category: item.category,
              caption: item.caption || null,
              isCover: item.isCover || idx === 0,
              position: idx,
            });
            if (up.data && (item.isCover || idx === 0)) {
              savedVehicle = { ...savedVehicle, photo_url: up.data.url };
            }
          } else if (item.externalUrl) {
            const up = await addVehiclePhotoByUrl({
              sellerId,
              vehicleId: savedVehicle.id,
              url: item.externalUrl,
              category: item.category,
              caption: item.caption || null,
              isCover: item.isCover || idx === 0,
              position: idx,
            });
            if (up.data && (item.isCover || idx === 0)) {
              savedVehicle = { ...savedVehicle, photo_url: up.data.url };
            }
          }
        }
      }

      onSuccess(savedVehicle, Boolean(options?.openExtractor));
      onClose();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Eccezione imprevista durante il salvataggio');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  const photoCount = isEditing ? persistedImages.length : stagedPhotos.length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F1615]/60 backdrop-blur-[2px] select-none font-sans">
      <div className="w-full max-w-4xl bg-white border border-[#DCE4E2] rounded-2xl shadow-2xl flex flex-col max-h-[92vh] overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-[#121B1A] text-white border-b border-[#253331] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#0A6256]/40 border border-[#198575]/40 text-[#5EEAD4] flex items-center justify-center">
              <Car className="w-4.5 h-4.5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">
                {isEditing ? 'Modifica Veicolo in Demolizione' : 'Registra Veicolo in Demolizione'}
              </h2>
              <p className="text-[11px] text-[#9AB0AC]">
                Scheda veicolo fisico completo · Pubblicabile su Autopia Shop come fonte ricambi su richiesta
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

        {/* Sub-navigation Tabs */}
        <div className="px-6 py-2.5 bg-[#F6F8F8] border-b border-[#DCE4E2] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="inline-flex items-center gap-1 p-1 bg-[#E5ECEA] rounded-xl">
            <button
              type="button"
              onClick={() => setActiveTab('identity')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                activeTab === 'identity' ? 'bg-[#121B1A] text-white' : 'text-[#455451] hover:text-[#131C1B]'
              }`}
            >
              <DatabaseIcon className="w-3.5 h-3.5" />
              <span>1. Identificazione & Modello</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('specs')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                activeTab === 'specs' ? 'bg-[#121B1A] text-white' : 'text-[#455451] hover:text-[#131C1B]'
              }`}
            >
              <Tag className="w-3.5 h-3.5" />
              <span>2. Dati Tecnici, Piazzale & Shop</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('media')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                activeTab === 'media' ? 'bg-[#121B1A] text-white' : 'text-[#455451] hover:text-[#131C1B]'
              }`}
            >
              <Camera className="w-3.5 h-3.5" />
              <span>3. Fotografie ({photoCount})</span>
            </button>
          </div>

          <span className="font-mono text-[11px] font-bold text-[#074E44] bg-[#EAF3F1] border border-[#C6DFDA] px-2.5 py-1 rounded-md">
            ID interno: {internalCode || 'Auto'}
          </span>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
          {formError && <AlertBanner tone="danger">{formError}</AlertBanner>}

          {conflictRemote && (
            <AlertBanner
              tone="warning"
              title="Conflitto di sincronizzazione rilevato"
              action={
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() => {
                      populateFieldsFromVehicle(conflictRemote);
                      setConflictRemote(null);
                      setFormError(null);
                    }}
                  >
                    Carica versione remota
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="danger"
                    onClick={() => executeSubmit({ forceOverwrite: true })}
                  >
                    Sovrascrivi comunque
                  </Button>
                </div>
              }
            >
              Il veicolo risulta aggiornato il{' '}
              <span className="font-mono font-semibold">
                {new Date(conflictRemote.updated_at).toLocaleString('it-IT')}
              </span>{' '}
              da {conflictRemote.sync_source === 'shop' ? 'Autopia Shop' : 'un altro operatore'}.
            </AlertBanner>
          )}

          {/* TAB 1: IDENTIFICAZIONE E CATALOGO */}
          {activeTab === 'identity' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#EEF2F1]">
                <div>
                  <h3 className="text-xs font-bold text-[#074E44] uppercase tracking-wider">
                    Abbinamento Catalogo o Inserimento Flessibile
                  </h3>
                  <p className="text-[11px] text-[#5C6B68] mt-0.5">
                    Collega un modello del catalogo centrale Autopia oppure compila liberamente marca/modello senza campi obbligatori sconosciuti.
                  </p>
                </div>

                <div className="inline-flex items-center gap-1 p-1 bg-[#E9EFEE] border border-[#DCE4E2] rounded-lg">
                  <button
                    type="button"
                    onClick={() => setEntryMode('catalog')}
                    className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                      entryMode === 'catalog' ? 'bg-[#121B1A] text-white' : 'text-[#455451]'
                    }`}
                  >
                    Catalogo Autopia
                  </button>
                  <button
                    type="button"
                    onClick={() => setEntryMode('manual')}
                    className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                      entryMode === 'manual' ? 'bg-[#121B1A] text-white' : 'text-[#455451]'
                    }`}
                  >
                    Inserimento libero
                  </button>
                </div>
              </div>

              {entryMode === 'catalog' && (
                <div className="space-y-3">
                  {isLoadingCatalogItem && (
                    <div className="p-4 bg-[#F7FAF9] border border-[#E2E8E7] rounded-xl flex items-center justify-center gap-2 text-[#5C6B68]">
                      <Loader2 className="w-4 h-4 animate-spin text-[#074E44]" />
                      <span>Caricamento configurazione dal catalogo...</span>
                    </div>
                  )}

                  {catalogLoadError && !isLoadingCatalogItem && (
                    <AlertBanner tone="warning">{catalogLoadError}</AlertBanner>
                  )}

                  {selectedCatalogVehicle && !isLoadingCatalogItem ? (
                    <div className="bg-[#F7FAF9] border border-[#C6DFDA] rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-bold text-[#1A2322]">
                            {selectedCatalogVehicle.make} {selectedCatalogVehicle.model}
                          </span>
                          <StatusBadge tone="brand">
                            <CheckCircle2 className="w-3 h-3" />
                            <span>Catalogo collegato</span>
                          </StatusBadge>
                        </div>
                        <div className="text-[11px] text-[#5C6B68]">
                          {selectedCatalogVehicle.version || 'Standard'} · {selectedCatalogVehicle.engine || '—'} ·{' '}
                          {selectedCatalogVehicle.fuel_type || '—'} ({selectedCatalogVehicle.year_from || '—'}–
                          {selectedCatalogVehicle.year_to || 'oggi'})
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="secondary"
                        size="xs"
                        onClick={() => setSelectedCatalogVehicle(null)}
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>Cambia o scollega</span>
                      </Button>
                    </div>
                  ) : (
                    <div className="bg-[#F7FAF9] border border-[#E2E8E7] rounded-xl p-4 space-y-3">
                      <div className="inline-flex items-center gap-1 p-1 bg-[#E9EFEE] border border-[#DCE4E2] rounded-lg">
                        <button
                          type="button"
                          onClick={() => setSelectionMode('quick')}
                          className={`px-3 py-1 rounded-md text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                            selectionMode === 'quick' ? 'bg-[#121B1A] text-white' : 'text-[#566663]'
                          }`}
                        >
                          <Search className="w-3.5 h-3.5" />
                          <span>Ricerca rapida</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectionMode('cascade')}
                          className={`px-3 py-1 rounded-md text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                            selectionMode === 'cascade' ? 'bg-[#121B1A] text-white' : 'text-[#566663]'
                          }`}
                        >
                          <Layers className="w-3.5 h-3.5" />
                          <span>Selezione guidata</span>
                        </button>
                      </div>

                      {selectionMode === 'quick' && (
                        <div className="space-y-2.5">
                          <div className="relative">
                            <Search className="w-4 h-4 text-[#7B8B88] absolute left-3 top-2.5" />
                            <input
                              type="text"
                              placeholder="Es. 'Fiat Panda 1.2', 'Volkswagen Golf 7 TDI', 'BMW 320d'..."
                              value={quickSearchTerm}
                              onChange={(e) => handleQuickSearchChange(e.target.value)}
                              className={`${uiClasses.input} pl-9 pr-8`}
                            />
                            {isSearchingQuick && (
                              <Loader2 className="w-4 h-4 text-[#074E44] animate-spin absolute right-3 top-2.5" />
                            )}
                          </div>

                          {quickSearchError && <AlertBanner tone="danger">{quickSearchError}</AlertBanner>}

                          {hasSearchedQuick && !isSearchingQuick && quickSearchResults.length === 0 && (
                            <div className="p-3 bg-white border border-dashed border-[#D7E0DE] rounded-lg text-center text-[#5C6B68]">
                              Nessun modello trovato nel catalogo. Puoi comunque compilare marca e modello manualmente qui sotto.
                            </div>
                          )}

                          {quickSearchResults.length > 0 && (
                            <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                              {quickSearchResults.map((variant) => (
                                <div
                                  key={variant.id}
                                  onClick={() => handleSelectVariant(variant)}
                                  className="p-2.5 bg-white hover:bg-[#EAF3F1]/60 border border-[#E2E8E7] hover:border-[#074E44]/50 rounded-lg cursor-pointer flex items-center justify-between group"
                                >
                                  <div>
                                    <div className="font-bold text-[#1A2322] group-hover:text-[#074E44]">
                                      {variant.make} {variant.model}{' '}
                                      {variant.generation ? `[${variant.generation}]` : ''}{' '}
                                      <span className="font-mono font-normal text-[#5C6B68]">
                                        ({variant.year_from || '—'}–{variant.year_to || 'oggi'})
                                      </span>
                                    </div>
                                    <div className="text-[11px] text-[#5C6B68]">
                                      {variant.version || 'Standard'} · {variant.engine || '—'} · {variant.fuel_type || '—'}
                                    </div>
                                  </div>
                                  <ChevronRight className="w-4 h-4 text-[#7B8B88] group-hover:text-[#074E44]" />
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {selectionMode === 'cascade' && (
                        <div className="space-y-3">
                          {cascadeError && <AlertBanner tone="danger">{cascadeError}</AlertBanner>}
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                            <select
                              value={selectedMake}
                              onChange={(e) => handleMakeChange(e.target.value)}
                              disabled={isLoadingMakes}
                              className={uiClasses.select}
                            >
                              <option value="">{isLoadingMakes ? 'Caricamento...' : '1. Marca'}</option>
                              {availableMakes.map((m) => {
                                const d = makeDetails.find((x) => x.name === m);
                                return (
                                  <option key={m} value={m}>
                                    {m} {d ? `(${d.count})` : ''}
                                  </option>
                                );
                              })}
                            </select>

                            <select
                              value={selectedModel}
                              onChange={(e) => handleModelChange(e.target.value)}
                              disabled={!selectedMake || isLoadingModels}
                              className={uiClasses.select}
                            >
                              <option value="">{isLoadingModels ? 'Caricamento...' : '2. Modello'}</option>
                              {availableModels.map((m) => (
                                <option key={m} value={m}>
                                  {m}
                                </option>
                              ))}
                            </select>

                            <select
                              value={selectedGeneration}
                              onChange={(e) => handleGenerationChange(e.target.value)}
                              disabled={!selectedModel || isLoadingGenerations}
                              className={uiClasses.select}
                            >
                              <option value="">3. Tutte le serie</option>
                              {availableGenerations.map((g) => (
                                <option key={g} value={g}>
                                  {g}
                                </option>
                              ))}
                            </select>
                          </div>

                          {selectedModel && (
                            <div className="space-y-2">
                              {availableVariants.length > 4 && (
                                <input
                                  type="text"
                                  placeholder="Filtra varianti..."
                                  value={variantFilterTerm}
                                  onChange={(e) => setVariantFilterTerm(e.target.value)}
                                  className={uiClasses.input}
                                />
                              )}
                              {isLoadingVariants ? (
                                <div className="text-center py-3 text-[#5C6B68]">Caricamento varianti...</div>
                              ) : (
                                <div className="max-h-44 overflow-y-auto space-y-1.5">
                                  {availableVariants
                                    .filter((v) => {
                                      if (!variantFilterTerm.trim()) return true;
                                      const q = variantFilterTerm.toLowerCase();
                                      return (
                                        (v.version || '').toLowerCase().includes(q) ||
                                        (v.engine || '').toLowerCase().includes(q) ||
                                        (v.fuel_type || '').toLowerCase().includes(q)
                                      );
                                    })
                                    .map((variant) => (
                                      <div
                                        key={variant.id}
                                        onClick={() => handleSelectVariant(variant)}
                                        className="p-2 bg-white hover:bg-[#EAF3F1]/60 border border-[#E2E8E7] rounded-lg cursor-pointer flex items-center justify-between"
                                      >
                                        <div>
                                          <div className="font-semibold text-[#1A2322]">
                                            {variant.version || 'Standard'} ({variant.year_from || '—'}–{variant.year_to || 'oggi'})
                                          </div>
                                          <div className="text-[11px] text-[#5C6B68]">
                                            {variant.fuel_type || '—'} · {variant.engine || '—'} · {variant.power || '—'}
                                          </div>
                                        </div>
                                        <span className="text-[11px] font-semibold text-[#074E44]">Seleziona</span>
                                      </div>
                                    ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Campi identità veicolo fisico */}
              <div className="bg-white border border-[#DCE4E2] rounded-xl p-4 space-y-3">
                <div className="font-bold text-[#1A2322] text-xs">
                  Dati Identificativi dell&apos;Esemplare Fisico
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                  <div>
                    <label className={uiClasses.label}>Codice interno veicolo (univoco)</label>
                    <input
                      type="text"
                      value={internalCode}
                      onChange={(e) => setInternalCode(e.target.value.toUpperCase())}
                      placeholder="Es. VD-2026-0042"
                      className={`${uiClasses.input} font-mono uppercase`}
                    />
                  </div>
                  <div>
                    <label className={uiClasses.label}>Marca *</label>
                    <input
                      type="text"
                      required
                      value={make}
                      onChange={(e) => setMake(e.target.value)}
                      placeholder="Es. Fiat, Volkswagen, BMW..."
                      className={uiClasses.input}
                    />
                  </div>
                  <div>
                    <label className={uiClasses.label}>Modello *</label>
                    <input
                      type="text"
                      required
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      placeholder="Es. Panda, Golf 7, Serie 3..."
                      className={uiClasses.input}
                    />
                  </div>
                  <div>
                    <label className={uiClasses.label}>Versione / Allestimento</label>
                    <input
                      type="text"
                      value={version}
                      onChange={(e) => setVersion(e.target.value)}
                      placeholder="Es. Lounge, Highline (opzionale)"
                      className={uiClasses.input}
                    />
                  </div>
                  <div>
                    <label className={uiClasses.label}>Serie / Generazione</label>
                    <input
                      type="text"
                      value={generation}
                      onChange={(e) => setGeneration(e.target.value)}
                      placeholder="Es. 319, VII, E90 (opzionale)"
                      className={uiClasses.input}
                    />
                  </div>
                  <div>
                    <label className={uiClasses.label}>Anno immatricolazione / prod.</label>
                    <input
                      type="number"
                      min="1950"
                      max="2035"
                      value={year}
                      onChange={(e) => {
                        setYear(e.target.value);
                        setConfirmYearMismatch(false);
                      }}
                      placeholder="Es. 2017 (opzionale)"
                      className={`${uiClasses.input} tabular-nums`}
                    />
                  </div>
                </div>

                {isYearMismatch && selectedCatalogVehicle && (
                  <AlertBanner tone="warning" title="Anno diverso dall'intervallo catalogo">
                    <label className="flex items-center gap-2 cursor-pointer font-medium mt-1">
                      <input
                        type="checkbox"
                        checked={confirmYearMismatch}
                        onChange={(e) => setConfirmYearMismatch(e.target.checked)}
                        className="rounded border-amber-500 text-[#074E44]"
                      />
                      <span>Confermo comunque l&apos;anno ({yearNumber})</span>
                    </label>
                  </AlertBanner>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: SPECIFICHE TECNICHE, PIAZZALE RISERVATO & VETRINA SHOP */}
          {activeTab === 'specs' && (
            <div className="space-y-5">
              {/* Specifiche pubblicabili */}
              <div className="bg-white border border-[#DCE4E2] rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between border-b border-[#EEF2F1] pb-2">
                  <span className="font-bold text-[#074E44] flex items-center gap-1.5">
                    <Tag className="w-3.5 h-3.5" />
                    <span>Specifiche Tecniche (Campi facoltativi se non noti)</span>
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
                  <div>
                    <label className={uiClasses.label}>Motorizzazione / Codice</label>
                    <input
                      type="text"
                      value={engine}
                      onChange={(e) => setEngine(e.target.value)}
                      placeholder="Es. 1.3 MultiJet / 199A9000"
                      className={uiClasses.input}
                    />
                  </div>
                  <div>
                    <label className={uiClasses.label}>Cilindrata</label>
                    <input
                      type="text"
                      value={displacement}
                      onChange={(e) => setDisplacement(e.target.value)}
                      placeholder="Es. 1248 cc"
                      className={uiClasses.input}
                    />
                  </div>
                  <div>
                    <label className={uiClasses.label}>Alimentazione</label>
                    <select
                      value={fuelType}
                      onChange={(e) => setFuelType(e.target.value)}
                      className={uiClasses.select}
                    >
                      <option value="">Non specificata</option>
                      {FUEL_TYPE_OPTIONS.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={uiClasses.label}>Potenza</label>
                    <input
                      type="text"
                      value={power}
                      onChange={(e) => setPower(e.target.value)}
                      placeholder="Es. 70 kW / 95 CV"
                      className={uiClasses.input}
                    />
                  </div>

                  <div>
                    <label className={uiClasses.label}>Cambio</label>
                    <select
                      value={transmission}
                      onChange={(e) => setTransmission(e.target.value)}
                      className={uiClasses.select}
                    >
                      <option value="">Non specificato</option>
                      {TRANSMISSION_OPTIONS.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={uiClasses.label}>Carrozzeria</label>
                    <select
                      value={bodyStyle}
                      onChange={(e) => setBodyStyle(e.target.value)}
                      className={uiClasses.select}
                    >
                      <option value="">Non specificata</option>
                      {BODY_STYLE_OPTIONS.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={uiClasses.label}>Chilometraggio (km)</label>
                    <input
                      type="number"
                      min="0"
                      max="2500000"
                      value={mileage}
                      onChange={(e) => setMileage(e.target.value)}
                      placeholder="Es. 138000"
                      className={`${uiClasses.input} tabular-nums`}
                    />
                  </div>
                  <div>
                    <label className={uiClasses.label}>Colore carrozzeria</label>
                    <input
                      type="text"
                      value={color}
                      onChange={(e) => setColor(e.target.value)}
                      placeholder="Es. Grigio metallizzato"
                      className={uiClasses.input}
                    />
                  </div>
                </div>
              </div>

              {/* Blocco Autopia Shop */}
              <div className="bg-[#F7FAF9] border border-[#C6DFDA] rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DCE4E2] pb-2">
                  <span className="font-bold text-[#074E44] flex items-center gap-1.5">
                    <Store className="w-4 h-4" />
                    <span>Pubblicazione su Autopia Shop (Ricambi su richiesta)</span>
                  </span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    onClick={handleGenerateSafeDescription}
                    disabled={!make.trim() || !model.trim()}
                  >
                    <Wand2 className="w-3 h-3 text-[#074E44]" />
                    <span>Genera descrizione pubblica sicura</span>
                  </Button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className={uiClasses.label}>Stato su Autopia Shop</label>
                    <select
                      value={shopStatus}
                      onChange={(e) => setShopStatus(e.target.value as ShopVehicleStatus)}
                      className={uiClasses.select}
                    >
                      {SHOP_VEHICLE_STATUS_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="md:col-span-2">
                    <label className={uiClasses.label}>
                      Descrizione pubblica per clienti (senza targa, VIN o dati proprietario)
                    </label>
                    <textarea
                      rows={3}
                      value={publicDescription}
                      onChange={(e) => setPublicDescription(e.target.value)}
                      placeholder="Descrivi condizioni generali delle parti disponibili (es. anteriore integro, meccanica completa, interni in buono stato)..."
                      className={uiClasses.textarea}
                    />
                  </div>
                </div>
              </div>

              {/* Dati Riservati Interni */}
              <div className="bg-white border border-[#DCE4E2] rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF2F1] pb-2">
                  <span className="font-bold text-[#1A2322] flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-amber-700" />
                    <span>Dati Interni di Piazzale (Riservati — MAI visibili su Autopia Shop)</span>
                  </span>
                  <StatusBadge tone="warning">
                    <ShieldAlert className="w-3 h-3" />
                    <span>Esclusi da Shop pubblico</span>
                  </StatusBadge>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-3">
                  <div>
                    <label className={uiClasses.label}>Targa (interna)</label>
                    <input
                      type="text"
                      maxLength={12}
                      value={plate}
                      onChange={(e) => setPlate(e.target.value.toUpperCase())}
                      placeholder="AB123CD"
                      className={`${uiClasses.input} font-mono uppercase`}
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className={uiClasses.label}>Telaio VIN (interno)</label>
                    <input
                      type="text"
                      maxLength={20}
                      value={vin}
                      onChange={(e) => setVin(e.target.value.toUpperCase())}
                      placeholder="WAUZZZ..."
                      className={`${uiClasses.input} font-mono uppercase`}
                    />
                  </div>
                  <div>
                    <label className={uiClasses.label}>
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="w-3 h-3" />
                        <span>Ingresso</span>
                      </span>
                    </label>
                    <input
                      type="date"
                      value={arrivalDate}
                      onChange={(e) => setArrivalDate(e.target.value)}
                      className={uiClasses.input}
                    />
                  </div>
                  <div>
                    <label className={uiClasses.label}>
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3 h-3" />
                        <span>Posizione piazzale</span>
                      </span>
                    </label>
                    <input
                      type="text"
                      value={location}
                      onChange={(e) => setLocation(e.target.value)}
                      placeholder="Fila B4"
                      className={uiClasses.input}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className={uiClasses.label}>Stato lavorazione interna</label>
                    <select
                      value={status}
                      onChange={(e) => setStatus(e.target.value)}
                      className={uiClasses.select}
                    >
                      {VEHICLE_STATUS_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                      {status &&
                        !VEHICLE_STATUS_OPTIONS.some((o) => o.value === status) && (
                          <option value={status}>
                            {LEGACY_VEHICLE_STATUS_META[status]?.label || status}
                          </option>
                        )}
                    </select>
                  </div>
                  <div className="md:col-span-2">
                    <label className={uiClasses.label}>
                      <span className="inline-flex items-center gap-1">
                        <FileText className="w-3 h-3" />
                        <span>Note operative interne (non pubblicate)</span>
                      </span>
                    </label>
                    <textarea
                      rows={2}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Annotazioni su sinistro, documenti radiazione, parti mancanti..."
                      className={uiClasses.textarea}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: GALLERIA MULTIFOTO */}
          {activeTab === 'media' && (
            <VehicleGalleryEditor
              sellerId={sellerId}
              vehicleId={vehicleToEdit?.id || null}
              images={persistedImages}
              onImagesChange={setPersistedImages}
              stagedPhotos={stagedPhotos}
              onStagedPhotosChange={setStagedPhotos}
              onCoverChanged={(nextUrl) => setPhotoUrl(nextUrl || '')}
            />
          )}
        </div>

        {/* Footer Azioni */}
        <div className="px-6 py-3.5 bg-[#FAFBFB] border-t border-[#E2E8E7] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-[#5C6B68]">
            {make.trim() && model.trim() ? (
              <span>
                Veicolo:{' '}
                <strong className="text-[#1A2322]">
                  {make.trim()} {model.trim()}
                </strong>{' '}
                {year ? `(${year})` : ''}
              </span>
            ) : (
              <span className="text-amber-700 font-medium">
                Specifica almeno Marca e Modello per salvare
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={onClose} disabled={isSubmitting}>
              Annulla
            </Button>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={isSubmitting}
              disabled={isSubmitting || !make.trim() || !model.trim()}
              onClick={() => executeSubmit({ openExtractor: false })}
            >
              <Save className="w-3.5 h-3.5" />
              <span>{isEditing ? 'Salva modifiche' : 'Salva scheda'}</span>
            </Button>

            <Button
              type="button"
              variant="success"
              size="sm"
              loading={isSubmitting}
              disabled={isSubmitting || !make.trim() || !model.trim()}
              onClick={() => executeSubmit({ publishImmediately: true })}
            >
              <Store className="w-3.5 h-3.5" />
              <span>Salva e pubblica su Shop</span>
            </Button>

            {!isEditing && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={isSubmitting}
                disabled={isSubmitting || !make.trim() || !model.trim()}
                onClick={() => executeSubmit({ openExtractor: true })}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Salva ed estrai ricambi</span>
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

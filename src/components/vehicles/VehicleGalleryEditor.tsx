import React, { useState, useRef } from 'react';
import {
  Camera,
  Upload,
  Link2,
  Trash2,
  Star,
  Loader2,
  ArrowUp,
  ArrowDown,
  Image as ImageIcon,
} from 'lucide-react';
import type { SellerVehicleImage, VehicleImageCategory } from '../../types/vehicles';
import {
  VEHICLE_IMAGE_CATEGORIES,
  normalizeVehicleImageCategory,
} from '../../types/vehicles';
import {
  uploadVehiclePhoto,
  addVehiclePhotoByUrl,
  updateVehicleImageMeta,
  setCoverVehicleImage,
  deleteVehicleImage,
  validateVehicleImageFile,
} from '../../services/vehicleMediaService';
import { AlertBanner, Button, StatusBadge, uiClasses } from '../ui/DesignSystem';

export interface StagedVehiclePhoto {
  localId: string;
  file?: File;
  externalUrl?: string;
  previewUrl: string;
  category: VehicleImageCategory;
  caption: string;
  isCover: boolean;
}

interface VehicleGalleryEditorProps {
  sellerId: string;
  vehicleId?: string | null;
  images: SellerVehicleImage[];
  onImagesChange: (images: SellerVehicleImage[]) => void;
  stagedPhotos: StagedVehiclePhoto[];
  onStagedPhotosChange: (photos: StagedVehiclePhoto[]) => void;
  onCoverChanged?: (coverUrl: string | null) => void;
}

export const VehicleGalleryEditor: React.FC<VehicleGalleryEditorProps> = ({
  sellerId,
  vehicleId,
  images,
  onImagesChange,
  stagedPhotos,
  onStagedPhotosChange,
  onCoverChanged,
}) => {
  const isPersistedVehicle = Boolean(vehicleId);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedCategory, setSelectedCategory] = useState<VehicleImageCategory>('anteriore');
  const [urlInput, setUrlInput] = useState('');
  const [captionInput, setCaptionInput] = useState('');
  const [isUploading, setIsUploading] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const handleFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;

    const files = Array.from(fileList);
    setMediaError(null);

    if (!isPersistedVehicle || !vehicleId) {
      const nextStaged = [...stagedPhotos];
      for (const file of files) {
        const validation = validateVehicleImageFile(file);
        if (!validation.valid) {
          setMediaError(validation.error || 'File immagine non valido');
          continue;
        }
        const previewUrl = URL.createObjectURL(file);
        nextStaged.push({
          localId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          file,
          previewUrl,
          category: selectedCategory,
          caption: captionInput.trim(),
          isCover: nextStaged.length === 0,
        });
      }
      onStagedPhotosChange(nextStaged);
      setCaptionInput('');
      e.target.value = '';
      return;
    }

    setIsUploading(true);
    const updatedList = [...images];

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const isFirstCover = updatedList.length === 0 && i === 0;
        const res = await uploadVehiclePhoto({
          sellerId,
          vehicleId,
          file,
          category: selectedCategory,
          caption: captionInput.trim() || null,
          isCover: isFirstCover,
          position: updatedList.length,
        });

        if (res.error) {
          setMediaError(res.error);
        } else if (res.data) {
          updatedList.push(res.data);
          if (isFirstCover) onCoverChanged?.(res.data.url);
        }
      }
      onImagesChange(updatedList);
      setCaptionInput('');
    } finally {
      setIsUploading(false);
      e.target.value = '';
    }
  };

  const handleAddExternalUrl = async () => {
    const cleanUrl = urlInput.trim();
    if (!cleanUrl) return;
    setMediaError(null);

    try {
      const parsed = new URL(cleanUrl);
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        setMediaError("Inserisci un URL valido che inizi con https:// o http://");
        return;
      }
    } catch {
      setMediaError('Formato URL non valido');
      return;
    }

    if (!isPersistedVehicle || !vehicleId) {
      const nextStaged = [
        ...stagedPhotos,
        {
          localId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          externalUrl: cleanUrl,
          previewUrl: cleanUrl,
          category: selectedCategory,
          caption: captionInput.trim(),
          isCover: stagedPhotos.length === 0,
        },
      ];
      onStagedPhotosChange(nextStaged);
      setUrlInput('');
      setCaptionInput('');
      return;
    }

    setIsUploading(true);
    try {
      const isFirstCover = images.length === 0;
      const res = await addVehiclePhotoByUrl({
        sellerId,
        vehicleId,
        url: cleanUrl,
        category: selectedCategory,
        caption: captionInput.trim() || null,
        isCover: isFirstCover,
        position: images.length,
      });

      if (res.error) {
        setMediaError(res.error);
      } else if (res.data) {
        onImagesChange([...images, res.data]);
        if (isFirstCover) onCoverChanged?.(res.data.url);
        setUrlInput('');
        setCaptionInput('');
      }
    } finally {
      setIsUploading(false);
    }
  };

  const handleSetCover = async (img: SellerVehicleImage) => {
    if (!vehicleId) return;
    setMediaError(null);
    const res = await setCoverVehicleImage(sellerId, vehicleId, img);
    if (!res.success) {
      setMediaError(res.error || 'Impossibile impostare la copertina');
      return;
    }
    onImagesChange(
      images.map((item) => ({
        ...item,
        is_primary: item.id === img.id,
      }))
    );
    onCoverChanged?.(img.url);
  };

  const handleCategoryChange = async (img: SellerVehicleImage, category: VehicleImageCategory) => {
    setMediaError(null);
    const res = await updateVehicleImageMeta(sellerId, img.id, { category });
    if (res.error) {
      setMediaError(res.error);
      return;
    }
    onImagesChange(images.map((item) => (item.id === img.id ? { ...item, category } : item)));
  };

  const handleMove = async (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= images.length) return;
    const reordered = [...images];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIdx, 0, moved);
    const updated = reordered.map((item, idx) => ({ ...item, position: idx }));
    onImagesChange(updated);

    await Promise.all(
      updated
        .filter((it) => !it.id.startsWith('legacy-') && !it.id.startsWith('cover-'))
        .map((it) => updateVehicleImageMeta(sellerId, it.id, { position: it.position }))
    );
  };

  const handleDeletePersisted = async (img: SellerVehicleImage) => {
    if (!vehicleId) return;
    setMediaError(null);
    const res = await deleteVehicleImage(sellerId, vehicleId, img);
    if (!res.success) {
      setMediaError(res.error || 'Errore rimozione fotografia');
      return;
    }
    const remaining = images.filter((i) => i.id !== img.id).map((item, idx) => ({
      ...item,
      is_primary: res.nextCoverUrl ? item.url === res.nextCoverUrl && idx === 0 : false,
    }));
    onImagesChange(remaining);
    onCoverChanged?.(res.nextCoverUrl);
  };

  const handleRemoveStaged = (localId: string) => {
    const target = stagedPhotos.find((p) => p.localId === localId);
    if (target?.file && target.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(target.previewUrl);
    }
    const remaining = stagedPhotos.filter((p) => p.localId !== localId);
    if (remaining.length > 0 && !remaining.some((p) => p.isCover)) {
      remaining[0] = { ...remaining[0], isCover: true };
    }
    onStagedPhotosChange(remaining);
  };

  const totalCount = isPersistedVehicle ? images.length : stagedPhotos.length;

  return (
    <div className="space-y-3">
      {mediaError && <AlertBanner tone="danger">{mediaError}</AlertBanner>}

      {/* Controlli caricamento */}
      <div className="bg-[#F7FAF9] border border-[#DCE4E2] rounded-xl p-3.5 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
          <div className="md:col-span-4">
            <label className={uiClasses.label}>Vista / Categoria foto</label>
            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value as VehicleImageCategory)}
              className={uiClasses.select}
            >
              {VEHICLE_IMAGE_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-5">
            <label className={uiClasses.label}>Didascalia dettaglio (opzionale)</label>
            <input
              type="text"
              placeholder="Es. Muso integro, codice motore leggibile..."
              value={captionInput}
              onChange={(e) => setCaptionInput(e.target.value)}
              className={uiClasses.input}
            />
          </div>

          <div className="md:col-span-3 flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/avif"
              multiple
              onChange={handleFilesSelected}
              className="hidden"
            />
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={isUploading}
              onClick={() => fileInputRef.current?.click()}
              className="w-full"
            >
              {!isUploading && <Upload className="w-3.5 h-3.5" />}
              <span>{isUploading ? 'Caricamento...' : 'Carica dal PC'}</span>
            </Button>
          </div>
        </div>

        {/* Aggiunta alternativa via URL diretto */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-2 border-t border-[#E2E8E7]">
          <div className="relative flex-1">
            <Link2 className="w-3.5 h-3.5 text-[#7B8B88] absolute left-3 top-2.5" />
            <input
              type="url"
              placeholder="Oppure incolla URL diretto immagine (https://...)"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              className={`${uiClasses.input} pl-8 font-mono`}
            />
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!urlInput.trim() || isUploading}
            onClick={handleAddExternalUrl}
          >
            <Camera className="w-3.5 h-3.5" />
            <span>Aggiungi URL</span>
          </Button>
        </div>
      </div>

      {/* Griglia anteprime */}
      {totalCount === 0 ? (
        <div className="py-7 px-4 border border-dashed border-[#CEDAD7] rounded-xl bg-white text-center space-y-1">
          <ImageIcon className="w-6 h-6 text-[#7B8B88] mx-auto" />
          <p className="text-xs font-semibold text-[#1A2322]">Nessuna fotografia caricata</p>
          <p className="text-[11px] text-[#5C6B68]">
            Puoi caricare più viste (anteriore, posteriore, laterale, vano motore, interni e dettagli) ora o successivamente.
          </p>
        </div>
      ) : isPersistedVehicle ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {images.map((img, idx) => (
            <div
              key={img.id}
              className={`bg-white border rounded-xl overflow-hidden flex flex-col ${
                img.is_primary ? 'border-[#074E44] ring-1 ring-[#074E44]/20' : 'border-[#DCE4E2]'
              }`}
            >
              <div className="relative h-36 bg-[#F2F5F4] overflow-hidden">
                <img
                  src={img.url}
                  alt={img.caption || `Foto veicolo ${idx + 1}`}
                  className="w-full h-full object-cover"
                />
                <div className="absolute top-2 left-2 flex items-center gap-1">
                  {img.is_primary && (
                    <StatusBadge tone="brand">
                      <Star className="w-2.5 h-2.5 fill-current" />
                      <span>Copertina</span>
                    </StatusBadge>
                  )}
                </div>
              </div>

              <div className="p-2.5 space-y-2 text-[11px]">
                <select
                  value={normalizeVehicleImageCategory(img.category)}
                  disabled={img.id.startsWith('legacy-') || img.id.startsWith('cover-')}
                  onChange={(e) => handleCategoryChange(img, e.target.value as VehicleImageCategory)}
                  className="w-full bg-[#F7FAF9] border border-[#D7E0DE] rounded-md px-2 py-1 text-[11px] font-semibold text-[#1A2322]"
                >
                  {VEHICLE_IMAGE_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>

                {img.caption && (
                  <p className="text-[#5C6B68] truncate" title={img.caption}>
                    {img.caption}
                  </p>
                )}

                <div className="flex items-center justify-between pt-1 border-t border-[#EEF2F1]">
                  <div className="flex items-center gap-1">
                    {!img.is_primary && (
                      <button
                        type="button"
                        onClick={() => handleSetCover(img)}
                        title="Imposta come immagine principale"
                        className="px-2 py-1 rounded bg-[#EAF3F1] hover:bg-[#DCECE9] text-[#074E44] font-semibold cursor-pointer"
                      >
                        Copertina
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => handleMove(idx, -1)}
                      className="p-1 rounded hover:bg-[#EDF2F1] text-[#5C6B68] disabled:opacity-30 cursor-pointer"
                      title="Sposta prima"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === images.length - 1}
                      onClick={() => handleMove(idx, 1)}
                      className="p-1 rounded hover:bg-[#EDF2F1] text-[#5C6B68] disabled:opacity-30 cursor-pointer"
                      title="Sposta dopo"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleDeletePersisted(img)}
                    className="p-1 rounded hover:bg-red-50 text-red-600 cursor-pointer"
                    title="Rimuovi fotografia"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {stagedPhotos.map((sp, idx) => (
            <div
              key={sp.localId}
              className={`bg-white border rounded-xl overflow-hidden flex flex-col ${
                sp.isCover ? 'border-[#074E44] ring-1 ring-[#074E44]/20' : 'border-[#DCE4E2]'
              }`}
            >
              <div className="relative h-36 bg-[#F2F5F4] overflow-hidden">
                <img
                  src={sp.previewUrl}
                  alt={sp.caption || `Anteprima ${idx + 1}`}
                  className="w-full h-full object-cover"
                />
                {sp.isCover && (
                  <div className="absolute top-2 left-2">
                    <StatusBadge tone="brand">
                      <Star className="w-2.5 h-2.5 fill-current" />
                      <span>Copertina</span>
                    </StatusBadge>
                  </div>
                )}
              </div>

              <div className="p-2.5 space-y-2 text-[11px]">
                <select
                  value={sp.category}
                  onChange={(e) => {
                    const cat = e.target.value as VehicleImageCategory;
                    onStagedPhotosChange(
                      stagedPhotos.map((item) =>
                        item.localId === sp.localId ? { ...item, category: cat } : item
                      )
                    );
                  }}
                  className="w-full bg-[#F7FAF9] border border-[#D7E0DE] rounded-md px-2 py-1 text-[11px] font-semibold text-[#1A2322]"
                >
                  {VEHICLE_IMAGE_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>

                <div className="flex items-center justify-between pt-1 border-t border-[#EEF2F1]">
                  {!sp.isCover ? (
                    <button
                      type="button"
                      onClick={() =>
                        onStagedPhotosChange(
                          stagedPhotos.map((item) => ({
                            ...item,
                            isCover: item.localId === sp.localId,
                          }))
                        )
                      }
                      className="px-2 py-1 rounded bg-[#EAF3F1] hover:bg-[#DCECE9] text-[#074E44] font-semibold cursor-pointer"
                    >
                      Imposta copertina
                    </button>
                  ) : (
                    <span className="text-[#074E44] font-semibold">Immagine principale</span>
                  )}

                  <button
                    type="button"
                    onClick={() => handleRemoveStaged(sp.localId)}
                    className="p-1 rounded hover:bg-red-50 text-red-600 cursor-pointer"
                    title="Rimuovi"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {isUploading && (
        <div className="flex items-center gap-2 text-xs text-[#074E44] font-medium">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>Ottimizzazione e caricamento immagini su archivio Autopia in corso...</span>
        </div>
      )}
    </div>
  );
};

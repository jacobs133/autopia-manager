-- ==============================================================================
-- AUTOPIA ECOSYSTEM — MIGRAZIONE INTEGRATIVA VEICOLI IN DEMOLIZIONE (SHOP <-> MANAGER)
-- ==============================================================================
-- Script SQL idempotente e non distruttivo da eseguire nel SQL Editor di Supabase
-- DOPO la migrazione Shop `20261203100000_vehicles_in_demolizione_and_inquiries.sql`
-- (oppure anche standalone su un database già allineato).
--
-- COSA FA QUESTO SCRIPT SENZA INTACCARE NULLA DI AUTOPIA SHOP:
-- 1. Mantiene intatte tutte le tabelle, view e RPC già create da Autopia Shop:
--    - `public.seller_vehicles` (displacement, mileage, color, description, published_at, version_num)
--    - `public.seller_vehicle_images` (is_primary, category, trigger_sync_sv_primary_photo, policy RLS)
--    - `public.public_seller_vehicles` (view pubblica senza targa/VIN)
--    - `public.vehicle_part_inquiries` e RPC `save_seller_vehicle_safe`,
--      `change_seller_vehicle_status`, `submit_vehicle_part_inquiry`, `respond_vehicle_part_inquiry`.
-- 2. Aggiunge in modo additivo `internal_code`, `shop_status`, `public_description`, `archived_at`,
--    `sync_source` su `public.seller_vehicles` con trigger bidirezionale che mantiene sincronizzati
--    `status` <-> `shop_status` e `description` <-> `public_description` tra Shop e Manager.
-- 3. Estende `seller_vehicle_images` con la sola colonna opzionale `caption` (senza toccare policy/vincoli).
-- 4. Crea il bucket Storage `vehicle-images` usando la firma reale `public.has_role(auth.uid(), 'admin')`.
-- 5. Aggiunge la RPC `public.sync_seller_vehicle_shop_status` retrocompatibile con Manager.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. ESTENSIONE ADDITIVA E COMPATIBILE SU `public.seller_vehicles`
-- ------------------------------------------------------------------------------
ALTER TABLE public.seller_vehicles
  ADD COLUMN IF NOT EXISTS internal_code VARCHAR(64),
  ADD COLUMN IF NOT EXISTS displacement TEXT,
  ADD COLUMN IF NOT EXISTS mileage INTEGER,
  ADD COLUMN IF NOT EXISTS color TEXT,
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS public_description TEXT,
  ADD COLUMN IF NOT EXISTS shop_status VARCHAR(32) NOT NULL DEFAULT 'draft',
  ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sync_source VARCHAR(20) NOT NULL DEFAULT 'manager',
  ADD COLUMN IF NOT EXISTS version_num INTEGER NOT NULL DEFAULT 1;

-- Vincolo CHECK opzionale su shop_status
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'seller_vehicles_shop_status_check'
  ) THEN
    ALTER TABLE public.seller_vehicles
      ADD CONSTRAINT seller_vehicles_shop_status_check
      CHECK (shop_status IN ('draft', 'published', 'unavailable', 'archived'));
  END IF;
END $$;

-- Mantiene tutti gli stati di Autopia Shop + eventuali stati storici Manager
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'seller_vehicles_status_valid'
  ) THEN
    ALTER TABLE public.seller_vehicles DROP CONSTRAINT seller_vehicles_status_valid;
  END IF;

  ALTER TABLE public.seller_vehicles
    ADD CONSTRAINT seller_vehicles_status_valid CHECK (
      status IN (
        'in_lavorazione',
        'pubblicato',
        'temporaneamente_non_disponibile',
        'archiviato',
        'smontato',
        'esaurito',
        'in_attesa',
        'bonificato',
        'in_smontaggio',
        'completato',
        'demolito'
      )
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_seller_vehicles_shop_status
  ON public.seller_vehicles(seller_id, shop_status, updated_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_seller_vehicles_seller_internal_code
  ON public.seller_vehicles(seller_id, internal_code)
  WHERE seller_id IS NOT NULL AND internal_code IS NOT NULL AND length(trim(internal_code)) > 0;

-- Backfill iniziale non distruttivo
UPDATE public.seller_vehicles
SET
  internal_code = COALESCE(
    NULLIF(trim(internal_code), ''),
    'VD-' || to_char(COALESCE(created_at, now()), 'YYYY') || '-' || upper(substring(id::text from 1 for 6))
  ),
  shop_status = CASE status
    WHEN 'pubblicato' THEN 'published'
    WHEN 'temporaneamente_non_disponibile' THEN 'unavailable'
    WHEN 'archiviato' THEN 'archived'
    WHEN 'esaurito' THEN 'archived'
    ELSE shop_status
  END,
  public_description = COALESCE(public_description, description)
WHERE internal_code IS NULL
   OR trim(internal_code) = ''
   OR (status IN ('pubblicato', 'temporaneamente_non_disponibile', 'archiviato', 'esaurito') AND shop_status = 'draft')
   OR (public_description IS NULL AND description IS NOT NULL);

-- Trigger ponte bidirezionale `status` <-> `shop_status` e `description` <-> `public_description`
-- Si esegue prima del salvataggio così Shop (che usa `status`/`description`) e Manager
-- (che supporta anche `shop_status`/`public_description`) vedono sempre lo stesso stato coerente.
CREATE OR REPLACE FUNCTION public.zz_sync_seller_vehicle_shop_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Genera sempre un codice interno fisico univoco se assente
  IF NEW.internal_code IS NULL OR trim(NEW.internal_code) = '' THEN
    NEW.internal_code := 'VD-' || to_char(COALESCE(NEW.created_at, now()), 'YYYY') || '-' || upper(substring(COALESCE(NEW.id, gen_random_uuid())::text from 1 for 6));
  END IF;

  -- Sincronizzazione descrizione pubblica <-> description
  IF TG_OP = 'INSERT' THEN
    IF NEW.description IS NULL AND NEW.public_description IS NOT NULL THEN
      NEW.description := NEW.public_description;
    ELSIF NEW.public_description IS NULL AND NEW.description IS NOT NULL THEN
      NEW.public_description := NEW.description;
    END IF;

    -- Sincronizzazione stato iniziale
    IF NEW.status = 'pubblicato' OR NEW.shop_status = 'published' THEN
      NEW.status := 'pubblicato';
      NEW.shop_status := 'published';
      NEW.published_at := COALESCE(NEW.published_at, now());
    ELSIF NEW.status = 'temporaneamente_non_disponibile' OR NEW.shop_status = 'unavailable' THEN
      NEW.status := 'temporaneamente_non_disponibile';
      NEW.shop_status := 'unavailable';
    ELSIF NEW.status IN ('archiviato', 'esaurito') OR NEW.shop_status = 'archived' THEN
      IF NEW.status NOT IN ('archiviato', 'esaurito') THEN
        NEW.status := 'archiviato';
      END IF;
      NEW.shop_status := 'archived';
      NEW.archived_at := COALESCE(NEW.archived_at, now());
    ELSE
      NEW.shop_status := COALESCE(NEW.shop_status, 'draft');
    END IF;
  ELSE
    -- UPDATE: propaga la descrizione modificata all'altro campo se non modificato esplicitamente
    IF NEW.description IS DISTINCT FROM OLD.description AND NEW.public_description IS NOT DISTINCT FROM OLD.public_description THEN
      NEW.public_description := NEW.description;
    ELSIF NEW.public_description IS DISTINCT FROM OLD.public_description AND NEW.description IS NOT DISTINCT FROM OLD.description THEN
      NEW.description := NEW.public_description;
    END IF;

    -- Propaga stato modificato da Shop (`status`) -> `shop_status`
    IF NEW.status IS DISTINCT FROM OLD.status AND NEW.shop_status IS NOT DISTINCT FROM OLD.shop_status THEN
      IF NEW.status = 'pubblicato' THEN
        NEW.shop_status := 'published';
      ELSIF NEW.status = 'temporaneamente_non_disponibile' THEN
        NEW.shop_status := 'unavailable';
      ELSIF NEW.status IN ('archiviato', 'esaurito', 'demolito') THEN
        NEW.shop_status := 'archived';
      ELSE
        NEW.shop_status := 'draft';
      END IF;
    -- Propaga stato modificato da Manager (`shop_status`) -> `status`
    ELSIF NEW.shop_status IS DISTINCT FROM OLD.shop_status AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
      IF NEW.shop_status = 'published' THEN
        NEW.status := 'pubblicato';
      ELSIF NEW.shop_status = 'unavailable' THEN
        NEW.status := 'temporaneamente_non_disponibile';
      ELSIF NEW.shop_status = 'archived' THEN
        NEW.status := 'archiviato';
      ELSIF NEW.shop_status = 'draft' AND NEW.status IN ('pubblicato', 'temporaneamente_non_disponibile', 'archiviato') THEN
        NEW.status := 'in_lavorazione';
      END IF;
    END IF;

    IF NEW.shop_status = 'published' AND NEW.published_at IS NULL THEN
      NEW.published_at := now();
    END IF;

    IF NEW.shop_status = 'archived' THEN
      NEW.archived_at := COALESCE(NEW.archived_at, now());
    ELSE
      NEW.archived_at := NULL;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_zz_sync_seller_vehicle_shop_fields ON public.seller_vehicles;
CREATE TRIGGER trg_zz_sync_seller_vehicle_shop_fields
  BEFORE INSERT OR UPDATE ON public.seller_vehicles
  FOR EACH ROW
  EXECUTE FUNCTION public.zz_sync_seller_vehicle_shop_fields();


-- ------------------------------------------------------------------------------
-- 2. ESTENSIONE NON DISTRUTTIVA SU `public.seller_vehicle_images`
--    Mantiene integralmente colonne (`is_primary`, `category` ITA), policy e trigger Shop.
-- ------------------------------------------------------------------------------
ALTER TABLE public.seller_vehicle_images
  ADD COLUMN IF NOT EXISTS caption VARCHAR(255);


-- ------------------------------------------------------------------------------
-- 3. SUPABASE STORAGE BUCKET `vehicle-images` & POLICY DI ACCESSO
--    Utilizza la firma corretta di database: public.has_role(auth.uid(), 'admin')
-- ------------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'vehicle-images',
  'vehicle-images',
  true,
  10485760,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/avif']
)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Public read vehicle images bucket" ON storage.objects;
CREATE POLICY "Public read vehicle images bucket"
  ON storage.objects
  FOR SELECT
  TO anon, authenticated
  USING (bucket_id = 'vehicle-images');

DROP POLICY IF EXISTS "Sellers upload own vehicle images" ON storage.objects;
CREATE POLICY "Sellers upload own vehicle images"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'vehicle-images'
    AND (
      public.has_role(auth.uid(), 'admin'::public.app_role)
      OR (
        (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND public.is_approved_seller(((storage.foldername(name))[1])::uuid, auth.uid())
      )
    )
  );

DROP POLICY IF EXISTS "Sellers update own vehicle images" ON storage.objects;
CREATE POLICY "Sellers update own vehicle images"
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'vehicle-images'
    AND (
      public.has_role(auth.uid(), 'admin'::public.app_role)
      OR (
        (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND public.is_approved_seller(((storage.foldername(name))[1])::uuid, auth.uid())
      )
    )
  );

DROP POLICY IF EXISTS "Sellers delete own vehicle images" ON storage.objects;
CREATE POLICY "Sellers delete own vehicle images"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'vehicle-images'
    AND (
      public.has_role(auth.uid(), 'admin'::public.app_role)
      OR (
        (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND public.is_approved_seller(((storage.foldername(name))[1])::uuid, auth.uid())
      )
    )
  );


-- ------------------------------------------------------------------------------
-- 4. RPC DI SINCRONIZZAZIONE STATO SHOP <-> MANAGER CON LOCK OTTIMISTICO
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_seller_vehicle_shop_status(
  p_vehicle_id UUID,
  p_seller_id UUID,
  p_shop_status VARCHAR(32),
  p_expected_updated_at TIMESTAMPTZ DEFAULT NULL,
  p_source VARCHAR(20) DEFAULT 'manager'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_row public.seller_vehicles%ROWTYPE;
  v_mapped_status TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Utente non autenticato');
  END IF;

  IF NOT (public.is_approved_seller(p_seller_id, v_user_id) OR public.has_role(v_user_id, 'admin'::public.app_role)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Permessi insufficienti sul profilo venditore');
  END IF;

  IF p_shop_status NOT IN ('draft', 'published', 'unavailable', 'archived') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_STATUS', 'message', 'Stato pubblicazione non valido');
  END IF;

  v_mapped_status := CASE p_shop_status
    WHEN 'published' THEN 'pubblicato'
    WHEN 'unavailable' THEN 'temporaneamente_non_disponibile'
    WHEN 'archived' THEN 'archiviato'
    ELSE 'in_lavorazione'
  END;

  SELECT * INTO v_row
  FROM public.seller_vehicles
  WHERE id = p_vehicle_id AND seller_id = p_seller_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Veicolo non trovato');
  END IF;

  IF p_expected_updated_at IS NOT NULL AND date_trunc('milliseconds', v_row.updated_at) <> date_trunc('milliseconds', p_expected_updated_at) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'CONFLICT',
      'message', 'Il veicolo è stato modificato nel frattempo da un altro client (Shop o Manager).',
      'latest_updated_at', v_row.updated_at,
      'latest_shop_status', v_row.shop_status
    );
  END IF;

  UPDATE public.seller_vehicles
  SET
    shop_status = p_shop_status,
    status = v_mapped_status,
    sync_source = COALESCE(NULLIF(trim(p_source), ''), 'manager'),
    published_at = CASE WHEN p_shop_status = 'published' THEN COALESCE(published_at, now()) ELSE published_at END,
    archived_at = CASE WHEN p_shop_status = 'archived' THEN now() ELSE NULL END
  WHERE id = p_vehicle_id AND seller_id = p_seller_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'ok', true,
    'vehicle_id', v_row.id,
    'status', v_row.status,
    'shop_status', v_row.shop_status,
    'updated_at', v_row.updated_at
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.sync_seller_vehicle_shop_status(UUID, UUID, VARCHAR, TIMESTAMPTZ, VARCHAR) TO authenticated;

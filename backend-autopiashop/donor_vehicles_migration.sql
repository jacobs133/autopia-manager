-- ==============================================================================
-- AUTOPIA ECOSYSTEM — MIGRAZIONE GESTIONE & PUBBLICAZIONE VEICOLI IN DEMOLIZIONE
-- ==============================================================================
-- Script SQL idempotente (eseguibile più volte in sicurezza) per Supabase PostgreSQL.
-- Eseguire nel SQL Editor del progetto Supabase condiviso tra Autopia Shop e Autopia Manager.
--
-- COSA INTRODUCE QUESTA MIGRAZIONE (ADDITIVA / RETROCOMPATIBILE):
-- 1. Estende `public.seller_vehicles` con campi dedicati ai veicoli fisici completi
--    (codice interno, cilindrata, km, colore, descrizione pubblica, stato Shop).
-- 2. Crea o aggiorna `public.seller_vehicle_images` per la galleria fotografica multi-vista.
-- 3. Crea la vista pubblica sicura `public.public_shop_vehicles`
--    che ESCLUDE tassativamente `plate`, `vin`, `location`, `arrival_date` e `notes` interne.
-- 4. Crea o aggiorna `public.seller_vehicle_part_requests` per le richieste ricambi dei clienti
--    su veicoli completi pubblicati su Autopia Shop, con trigger in `public.notifications`.
-- 5. Configura il bucket Storage `vehicle-images` e le relative policy RLS.
-- 6. Introduce la funzione RPC `public.sync_seller_vehicle_shop_status` con protezione da
--    conflitti concorrenti (optimistic locking su `updated_at`).
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. ESTENSIONE TABELLA `public.seller_vehicles`
-- ------------------------------------------------------------------------------
ALTER TABLE public.seller_vehicles
  ADD COLUMN IF NOT EXISTS seller_id UUID REFERENCES public.seller_profiles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS internal_code VARCHAR(64),
  ADD COLUMN IF NOT EXISTS displacement VARCHAR(64),
  ADD COLUMN IF NOT EXISTS mileage INTEGER,
  ADD COLUMN IF NOT EXISTS color VARCHAR(80),
  ADD COLUMN IF NOT EXISTS public_description TEXT,
  ADD COLUMN IF NOT EXISTS shop_status VARCHAR(32) NOT NULL DEFAULT 'draft',
  ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sync_source VARCHAR(20) NOT NULL DEFAULT 'manager';

-- Eventuale backfill di `seller_id` se una tabella preesistente usava `user_id`
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'seller_vehicles'
      AND column_name = 'user_id'
  ) THEN
    EXECUTE $sql$
      UPDATE public.seller_vehicles sv
      SET seller_id = sp.id
      FROM public.seller_profiles sp
      WHERE sv.seller_id IS NULL
        AND sp.user_id = sv.user_id
    $sql$;
  END IF;
END $$;

-- Vincoli CHECK idempotenti su `public.seller_vehicles`
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'seller_vehicles_mileage_check'
  ) THEN
    ALTER TABLE public.seller_vehicles
      ADD CONSTRAINT seller_vehicles_mileage_check
      CHECK (mileage IS NULL OR mileage >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'seller_vehicles_shop_status_check'
  ) THEN
    ALTER TABLE public.seller_vehicles
      ADD CONSTRAINT seller_vehicles_shop_status_check
      CHECK (shop_status IN ('draft', 'published', 'unavailable', 'archived'));
  END IF;
END $$;

-- Assicura esistenza colonna collegamento su `public.inventories`
ALTER TABLE public.inventories
  ADD COLUMN IF NOT EXISTS seller_vehicle_id UUID REFERENCES public.seller_vehicles(id) ON DELETE SET NULL;

-- Indici operativi su `public.seller_vehicles`
CREATE INDEX IF NOT EXISTS idx_seller_vehicles_shop_status
  ON public.seller_vehicles(seller_id, shop_status, updated_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_seller_vehicles_seller_internal_code
  ON public.seller_vehicles(seller_id, internal_code)
  WHERE seller_id IS NOT NULL AND internal_code IS NOT NULL AND length(trim(internal_code)) > 0;

-- Backfill automatico del codice interno sui record esistenti privi di internal_code
UPDATE public.seller_vehicles
SET internal_code = 'VD-' || to_char(COALESCE(created_at, now()), 'YYYY') || '-' || upper(substring(id::text from 1 for 6))
WHERE internal_code IS NULL OR trim(internal_code) = '';

-- Trigger automatico `updated_at` e timestamp di pubblicazione/archiviazione
CREATE OR REPLACE FUNCTION public.touch_seller_vehicles_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  IF NEW.shop_status = 'published' AND (OLD.shop_status IS DISTINCT FROM 'published') AND NEW.published_at IS NULL THEN
    NEW.published_at := now();
  END IF;
  IF NEW.shop_status = 'archived' AND (OLD.shop_status IS DISTINCT FROM 'archived') THEN
    NEW.archived_at := now();
  ELSIF NEW.shop_status <> 'archived' THEN
    NEW.archived_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_seller_vehicles_touch_updated_at ON public.seller_vehicles;
CREATE TRIGGER trg_seller_vehicles_touch_updated_at
  BEFORE UPDATE ON public.seller_vehicles
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_seller_vehicles_updated_at();

-- ------------------------------------------------------------------------------
-- 2. GALLERIA FOTOGRAFICA CATEGORIZZATA `public.seller_vehicle_images`
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.seller_vehicle_images (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_vehicle_id UUID NOT NULL REFERENCES public.seller_vehicles(id) ON DELETE CASCADE,
  seller_id UUID REFERENCES public.seller_profiles(id) ON DELETE CASCADE,
  category VARCHAR(30) NOT NULL DEFAULT 'detail',
  url TEXT NOT NULL,
  storage_path TEXT,
  caption VARCHAR(255),
  is_cover BOOLEAN NOT NULL DEFAULT false,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Nel caso `public.seller_vehicle_images` esistesse già (es. creata dal lato Shop senza `seller_id`),
-- aggiunge in modo idempotente tutte le colonne necessarie prima di creare indici e policy RLS.
ALTER TABLE public.seller_vehicle_images
  ADD COLUMN IF NOT EXISTS seller_vehicle_id UUID REFERENCES public.seller_vehicles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS seller_id UUID REFERENCES public.seller_profiles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS category VARCHAR(30) NOT NULL DEFAULT 'detail',
  ADD COLUMN IF NOT EXISTS url TEXT,
  ADD COLUMN IF NOT EXISTS storage_path TEXT,
  ADD COLUMN IF NOT EXISTS caption VARCHAR(255),
  ADD COLUMN IF NOT EXISTS is_cover BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS position INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Backfill `seller_id` dai veicoli associati su eventuali record preesistenti
UPDATE public.seller_vehicle_images svi
SET seller_id = sv.seller_id
FROM public.seller_vehicles sv
WHERE svi.seller_vehicle_id = sv.id
  AND svi.seller_id IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'seller_vehicle_images_category_check'
  ) THEN
    ALTER TABLE public.seller_vehicle_images
      ADD CONSTRAINT seller_vehicle_images_category_check
      CHECK (category IN ('front', 'rear', 'side', 'engine_bay', 'interior', 'detail'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_seller_vehicle_images_vehicle
  ON public.seller_vehicle_images(seller_vehicle_id, position, created_at);

CREATE INDEX IF NOT EXISTS idx_seller_vehicle_images_seller
  ON public.seller_vehicle_images(seller_id);

ALTER TABLE public.seller_vehicle_images ENABLE ROW LEVEL SECURITY;

-- Policy venditori approvati e admin (gestione completa delle proprie immagini)
DROP POLICY IF EXISTS "Sellers manage own vehicle images" ON public.seller_vehicle_images;
CREATE POLICY "Sellers manage own vehicle images"
  ON public.seller_vehicle_images
  FOR ALL
  TO authenticated
  USING (
    public.is_approved_seller(seller_id, auth.uid())
    OR public.has_role('admin'::public.app_role, auth.uid())
  )
  WITH CHECK (
    public.is_approved_seller(seller_id, auth.uid())
    OR public.has_role('admin'::public.app_role, auth.uid())
  );

-- Policy lettura pubblica su Shop SOLO per veicoli attualmente pubblicati di venditori approvati
DROP POLICY IF EXISTS "Public view images of published donor vehicles" ON public.seller_vehicle_images;
CREATE POLICY "Public view images of published donor vehicles"
  ON public.seller_vehicle_images
  FOR SELECT
  TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.seller_vehicles sv
      WHERE sv.id = seller_vehicle_images.seller_vehicle_id
        AND sv.shop_status = 'published'
        AND public.seller_is_public(sv.seller_id)
    )
  );

-- ------------------------------------------------------------------------------
-- 3. VISTE PUBBLICHE SICURE PER AUTOPIA SHOP (PRIVACY BY DESIGN)
--    Non espongono MAI plate, vin, dati proprietario o note interne di piazzale.
-- ------------------------------------------------------------------------------
DROP VIEW IF EXISTS public.public_shop_vehicles;
CREATE VIEW public.public_shop_vehicles
WITH (security_invoker = false)
AS
SELECT
  sv.id,
  sv.seller_id,
  sv.catalog_vehicle_id,
  sv.internal_code,
  sv.make,
  sv.model,
  sv.version,
  sv.generation,
  sv.year,
  sv.engine,
  sv.displacement,
  sv.power,
  sv.fuel_type,
  sv.transmission,
  sv.body_style,
  sv.mileage,
  sv.color,
  sv.public_description,
  sv.photo_url,
  sv.shop_status,
  sv.published_at,
  sv.updated_at,
  sp.business_name AS seller_business_name,
  sp.city AS seller_city,
  sp.province AS seller_province,
  (
    SELECT count(*)::integer
    FROM public.inventories inv
    WHERE inv.seller_vehicle_id = sv.id
      AND inv.status = 'available'
      AND inv.quantity > 0
  ) AS available_parts_count
FROM public.seller_vehicles sv
JOIN public.seller_profiles sp ON sp.id = sv.seller_id
WHERE sv.shop_status = 'published'
  AND sp.status = 'approved';

GRANT SELECT ON public.public_shop_vehicles TO anon, authenticated;

COMMENT ON VIEW public.public_shop_vehicles IS
  'Vetrina pubblica veicoli completi in demolizione su Autopia Shop. Esclude tassativamente targa (plate), VIN e note interne.';

-- ------------------------------------------------------------------------------
-- 4. RICHIESTE RICAMBI CLIENTI SU VEICOLI COMPLETI (`public.seller_vehicle_part_requests`)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.seller_vehicle_part_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_vehicle_id UUID NOT NULL REFERENCES public.seller_vehicles(id) ON DELETE CASCADE,
  seller_id UUID REFERENCES public.seller_profiles(id) ON DELETE CASCADE,
  buyer_id UUID,
  requester_name VARCHAR(160) NOT NULL,
  requester_email VARCHAR(255) NOT NULL,
  requester_phone VARCHAR(40),
  requested_part_name VARCHAR(255) NOT NULL,
  requested_part_notes TEXT,
  status VARCHAR(30) NOT NULL DEFAULT 'new',
  seller_response TEXT,
  linked_inventory_id UUID REFERENCES public.inventories(id) ON DELETE SET NULL,
  responded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Nel caso `public.seller_vehicle_part_requests` esistesse già senza alcune colonne
ALTER TABLE public.seller_vehicle_part_requests
  ADD COLUMN IF NOT EXISTS seller_vehicle_id UUID REFERENCES public.seller_vehicles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS seller_id UUID REFERENCES public.seller_profiles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS buyer_id UUID,
  ADD COLUMN IF NOT EXISTS requester_name VARCHAR(160),
  ADD COLUMN IF NOT EXISTS requester_email VARCHAR(255),
  ADD COLUMN IF NOT EXISTS requester_phone VARCHAR(40),
  ADD COLUMN IF NOT EXISTS requested_part_name VARCHAR(255),
  ADD COLUMN IF NOT EXISTS requested_part_notes TEXT,
  ADD COLUMN IF NOT EXISTS status VARCHAR(30) NOT NULL DEFAULT 'new',
  ADD COLUMN IF NOT EXISTS seller_response TEXT,
  ADD COLUMN IF NOT EXISTS linked_inventory_id UUID REFERENCES public.inventories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS responded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Backfill `seller_id` sui record preesistenti se mancante
UPDATE public.seller_vehicle_part_requests req
SET seller_id = sv.seller_id
FROM public.seller_vehicles sv
WHERE req.seller_vehicle_id = sv.id
  AND req.seller_id IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'seller_vehicle_part_requests_status_check'
  ) THEN
    ALTER TABLE public.seller_vehicle_part_requests
      ADD CONSTRAINT seller_vehicle_part_requests_status_check
      CHECK (status IN ('new', 'in_progress', 'replied', 'closed'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sv_part_requests_seller_status
  ON public.seller_vehicle_part_requests(seller_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sv_part_requests_vehicle
  ON public.seller_vehicle_part_requests(seller_vehicle_id, created_at DESC);

ALTER TABLE public.seller_vehicle_part_requests ENABLE ROW LEVEL SECURITY;

-- Policy: venditore proprietario o admin gestisce e legge le richieste ricevute
DROP POLICY IF EXISTS "Sellers manage own donor vehicle requests" ON public.seller_vehicle_part_requests;
CREATE POLICY "Sellers manage own donor vehicle requests"
  ON public.seller_vehicle_part_requests
  FOR ALL
  TO authenticated
  USING (
    public.is_approved_seller(seller_id, auth.uid())
    OR public.has_role('admin'::public.app_role, auth.uid())
  )
  WITH CHECK (
    public.is_approved_seller(seller_id, auth.uid())
    OR public.has_role('admin'::public.app_role, auth.uid())
  );

-- Policy: cliente Shop può consultare le proprie richieste inviate
DROP POLICY IF EXISTS "Buyers view own donor vehicle requests" ON public.seller_vehicle_part_requests;
CREATE POLICY "Buyers view own donor vehicle requests"
  ON public.seller_vehicle_part_requests
  FOR SELECT
  TO authenticated
  USING (buyer_id = auth.uid());

-- Policy: visitatore / cliente su Autopia Shop può inviare richieste SOLO per veicoli pubblicati
DROP POLICY IF EXISTS "Public create request on published donor vehicle" ON public.seller_vehicle_part_requests;
CREATE POLICY "Public create request on published donor vehicle"
  ON public.seller_vehicle_part_requests
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.seller_vehicles sv
      WHERE sv.id = seller_vehicle_part_requests.seller_vehicle_id
        AND sv.seller_id = seller_vehicle_part_requests.seller_id
        AND sv.shop_status = 'published'
        AND public.seller_is_public(sv.seller_id)
    )
    AND status = 'new'
  );

-- Trigger notifica automatica al demolitore quando arriva una richiesta da Autopia Shop
CREATE OR REPLACE FUNCTION public.notify_seller_on_donor_part_request()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seller_user_id UUID;
  v_vehicle_label TEXT;
BEGIN
  SELECT sp.user_id INTO v_seller_user_id
  FROM public.seller_profiles sp
  WHERE sp.id = NEW.seller_id;

  SELECT trim(sv.make || ' ' || sv.model || COALESCE(' (' || sv.year::text || ')', ''))
  INTO v_vehicle_label
  FROM public.seller_vehicles sv
  WHERE sv.id = NEW.seller_vehicle_id;

  IF v_seller_user_id IS NOT NULL THEN
    INSERT INTO public.notifications (user_id, type, title, body, link, channel)
    VALUES (
      v_seller_user_id,
      'donor_vehicle_part_request',
      'Nuova richiesta ricambio su veicolo',
      COALESCE(NEW.requested_part_name, 'Ricambio richiesto') || ' — ' || COALESCE(v_vehicle_label, 'Veicolo in demolizione'),
      '/vehicles/' || NEW.seller_vehicle_id::text,
      'in_app'
    );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_seller_donor_part_request ON public.seller_vehicle_part_requests;
CREATE TRIGGER trg_notify_seller_donor_part_request
  AFTER INSERT ON public.seller_vehicle_part_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_seller_on_donor_part_request();

-- ------------------------------------------------------------------------------
-- 5. SUPABASE STORAGE BUCKET `vehicle-images` & POLICY DI ACCESSO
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
      public.has_role('admin'::public.app_role, auth.uid())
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
      public.has_role('admin'::public.app_role, auth.uid())
      OR (
        (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND public.is_approved_seller(((storage.foldername(name))[1])::uuid, auth.uid())
      )
    )
  );

-- ------------------------------------------------------------------------------
-- 6. RPC DI SINCRONIZZAZIONE BIDIREZIONALE CON CONTROLLO CONFLITTI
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
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Utente non autenticato');
  END IF;

  IF NOT (public.is_approved_seller(p_seller_id, v_user_id) OR public.has_role('admin'::public.app_role, v_user_id)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Permessi insufficienti sul profilo venditore');
  END IF;

  IF p_shop_status NOT IN ('draft', 'published', 'unavailable', 'archived') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_STATUS', 'message', 'Stato pubblicazione non valido');
  END IF;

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
    sync_source = COALESCE(NULLIF(trim(p_source), ''), 'manager'),
    published_at = CASE WHEN p_shop_status = 'published' THEN COALESCE(published_at, now()) ELSE published_at END,
    archived_at = CASE WHEN p_shop_status = 'archived' THEN now() ELSE NULL END
  WHERE id = p_vehicle_id AND seller_id = p_seller_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'ok', true,
    'vehicle_id', v_row.id,
    'shop_status', v_row.shop_status,
    'updated_at', v_row.updated_at
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.sync_seller_vehicle_shop_status(UUID, UUID, VARCHAR, TIMESTAMPTZ, VARCHAR) TO authenticated;

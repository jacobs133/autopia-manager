# Integrazione Bidirezionale Veicoli in Demolizione (Autopia Shop ↔ Autopia Manager)

Questo documento descrive l'architettura condivisa su **Supabase** affinché **Autopia Shop** e **Autopia Manager** possano operare in modo **paritario e indipendente** sullo stesso schema dati, senza duplicati e senza rendere obbligatoria l'app desktop.

---

## 1. Ordine di Esecuzione Migrazioni

1. Migrazione principale Autopia Shop (`20261203100000_vehicles_in_demolizione_and_inquiries.sql`, già applicata):
   - Estende `public.seller_vehicles` (`displacement`, `mileage`, `color`, `description`, `published_at`, `version_num`, stati Shop).
   - Crea `public.seller_vehicle_images` (`is_primary`, `category` in italiano, trigger `trigger_sync_sv_primary_photo`, RLS sicura).
   - Crea la view pubblica `public.public_seller_vehicles` (senza `plate`, `vin`, `location`, `arrival_date`, `notes`).
   - Crea `public.vehicle_part_inquiries` e le RPC `save_seller_vehicle_safe`, `change_seller_vehicle_status`, `submit_vehicle_part_inquiry`, `respond_vehicle_part_inquiry`.
2. Migrazione integrativa ponte (`backend-autopiashop/donor_vehicles_migration.sql`):
   - Completamente additiva e idempotente: aggiunge `internal_code`, `shop_status`, `public_description`, `archived_at`, `sync_source`, trigger di sincronizzazione bidirezionale `status` ↔ `shop_status` / `description` ↔ `public_description`, bucket Storage `vehicle-images` (con `public.has_role(auth.uid(), 'admin')`), colonna opzionale `caption` su `seller_vehicle_images` e RPC `sync_seller_vehicle_shop_status`.

---

## 2. Schema Condiviso Utilizzato da Entrambi i Client

- **`public.seller_vehicles`**:
  - Stati sincronizzati: `'in_lavorazione'` (`draft`), `'pubblicato'` (`published`), `'temporaneamente_non_disponibile'` (`unavailable`), `'archiviato'` (`archived`), oltre a `'smontato'` / `'esaurito'`.
  - Dati riservati (MAI esposti nella view pubblica `public_seller_vehicles` o in risposte anon): `plate`, `vin`, `location`, `arrival_date`, `notes`.
- **`public.seller_vehicle_images`**:
  - Categorie: `'anteriore'`, `'posteriore'`, `'laterale'`, `'vano_motore'`, `'interni'`, `'dettaglio'`, `'altro'`.
  - Foto copertina: `is_primary = true` (sincronizza automaticamente `seller_vehicles.photo_url`).
- **`public.vehicle_part_inquiries`**:
  - Stati: `'nuova'`, `'in_gestione'`, `'risposta_inviata'`, `'chiusa'`.
  - Gestione risposte e lock ottimistico tramite RPC `public.respond_vehicle_part_inquiry`.
- **Collegamento Ricambi (`public.inventories.seller_vehicle_id`)**:
  - Solo i ricambi effettivamente estratti e pubblicati compaiono disponibili su Shop; la checklist dei componenti rimanenti su Manager resta esclusivamente interna.

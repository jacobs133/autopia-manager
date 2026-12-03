# Integrazione Bidirezionale Veicoli in Demolizione (Autopia Shop ↔ Autopia Manager)

Questo documento descrive l'architettura condivisa su **Supabase** affinché **Autopia Shop** e **Autopia Manager** possano operare in modo **paritario e indipendente** sui veicoli completi in demolizione e sulle richieste ricambi su richiesta.

> **Principio cardine:** Autopia Manager è uno strumento desktop aggiuntivo per i demolitori, **non obbligatorio**. Tutte le entità vivono direttamente su Supabase e sono usabili interamente anche dal pannello venditore di Autopia Shop.

---

## 1. Attivazione Schema Database

Eseguire nel **SQL Editor** di Supabase il file:

```text
backend-autopiashop/donor_vehicles_migration.sql
```

Lo script è **100% idempotente** e retrocompatibile con `public.seller_vehicles` e `public.inventories`.

---

## 2. Modello Dati Condiviso

### 2.1 Veicoli Fisici (`public.seller_vehicles`)
- Identificativo univoco interno per l'esemplare fisico: `internal_code` (distinto da `catalog_vehicle_id`, FK verso `public.vehicles`).
- Dati tecnici opzionali: `make`, `model`, `version`, `generation`, `year`, `engine`, `displacement`, `power`, `fuel_type`, `transmission`, `body_style`, `mileage`, `color`, `public_description`.
- Dati riservati interni (MAI esposti al pubblico): `plate`, `vin`, `location`, `arrival_date`, `notes`.
- Stato lavorazione interna (`status`): `in_attesa`, `bonificato`, `in_smontaggio`, `completato`, `demolito`.
- Stato vetrina Shop (`shop_status`):
  - `draft` — **In lavorazione** (visibile solo al demolitore)
  - `published` — **Pubblicato** (visibile su Autopia Shop come fonte ricambi su richiesta)
  - `unavailable` — **Temporaneamente non disponibile** (nascosto dalla ricerca attiva)
  - `archived` — **Archiviato** (nascosto dallo Shop, storico preservato)

### 2.2 Vetrina Pubblica Sicura (`public.public_shop_vehicles`)
Su Autopia Shop, le pagine pubbliche devono interrogare **`public.public_shop_vehicles`** (mai direttamente `seller_vehicles` per visite pubbliche/anonime).  
La vista espone esclusivamente i veicoli con `shop_status = 'published'` di venditori `approved` e **omette per costruzione** `plate`, `vin`, `location`, `arrival_date` e `notes`.

### 2.3 Galleria Fotografica (`public.seller_vehicle_images` + Storage `vehicle-images`)
- Path su bucket `vehicle-images`: `{seller_id}/{seller_vehicle_id}/{uuid}.{ext}`
- Categorie supportate:
  - `front` (*Vista anteriore*)
  - `rear` (*Vista posteriore*)
  - `side` (*Vista laterale*)
  - `engine_bay` (*Vano motore*)
  - `interior` (*Interni*)
  - `detail` (*Dettagli utili*)
- Il flag `is_cover = true` mantiene sincronizzato `seller_vehicles.photo_url` per compatibilità con card e viste rapide.

### 2.4 Collegamento Veicolo ↔ Ricambi (`public.inventories.seller_vehicle_id`)
- Ogni ricambio estratto e messo a magazzino punta a `inventories.seller_vehicle_id = seller_vehicles.id`.
- I componenti ancora da smontare/catalogare restano un promemoria operativo interno e **non** vengono mai generati come disponibilità vendibile automatica.

### 2.5 Richieste Ricambi su Veicoli (`public.seller_vehicle_part_requests`)
- I clienti su Autopia Shop inviano richieste su un veicolo pubblicato inserendo:
  `seller_vehicle_id`, `seller_id`, `requester_name`, `requester_email`, `requester_phone`, `requested_part_name`, `requested_part_notes`.
- Stati gestibili sia da Shop che da Manager:
  - `new` (**Nuova**)
  - `in_progress` (**In gestione**)
  - `replied` (**Risposta inviata**)
  - `closed` (**Chiusa**)
- Un trigger PostgreSQL crea automaticamente una notifica in `public.notifications` per il venditore ad ogni nuova richiesta.

---

## 3. Sincronizzazione Bidirezionale & Protezione Conflitti

- **Sorgente unica di verità**: sia Shop che Manager leggono e scrivono su `seller_vehicles`, `seller_vehicle_images` e `seller_vehicle_part_requests` senza archivi locali separati o duplicati.
- **Protezione da conflitti (`updated_at`)**:
  - Le modifiche di stato o metadati trasmettono `expected_updated_at`.
  - Se nel frattempo l'altro client (Shop o Manager) ha aggiornato il veicolo, la modifica segnala il conflitto mostrando l'ultimo stato remoto invece di sovrascriverlo silenziosamente.
- **Realtime**: entrambi i client possono sottoscriversi ai cambiamenti Postgres (`postgres_changes` su `seller_vehicles` e `seller_vehicle_part_requests` filtrati per `seller_id`).

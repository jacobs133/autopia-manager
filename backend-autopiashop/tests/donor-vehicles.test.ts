import assert from 'node:assert';
import {
  buildPrivacySafeShopPayload,
  normalizeShopVehicleStatus,
  getVehicleInternalCode,
  extractVehicleMileage,
  type SellerVehicle,
} from '../../src/types/vehicles';
import {
  generateInternalVehicleCode,
  generatePublicVehicleDescription,
  computeUncataloguedChecklist,
} from '../../src/services/vehiclesService';
import {
  normalizeInquiryStatus,
  getAllowedNextInquiryStatuses,
} from '../../src/services/vehicleInquiriesService';
import {
  validateVehicleImageFile,
  isSchemaMissingError,
} from '../../src/services/vehicleMediaService';
import type { InventoryItem } from '../../src/types/inventory';

console.log('===============================================================');
console.log('   TEST SUITE: VEICOLI COMPLETI IN DEMOLIZIONE & AUTOPIA SHOP  ');
console.log('===============================================================');

const baseVehicle: SellerVehicle = {
  id: '88f3b21a-7e44-4d1c-9f22-123456789abc',
  seller_id: 'seller-001',
  catalog_vehicle_id: 'cat-golf7-20tdi',
  internal_code: 'VD-2026-88F3B2',
  plate: 'AB123CD',
  vin: 'WVWZZZAUZHW123456',
  make: 'Volkswagen',
  model: 'Golf',
  generation: 'VII',
  version: '2.0 TDI 150 CV Highline',
  year: 2017,
  engine: 'CRMB',
  displacement: '1968 cc',
  fuel_type: 'Diesel',
  power: '110 kW (150 CV)',
  transmission: 'Manuale 6 marce',
  body_style: 'Berlina 5 porte',
  mileage: 138400,
  color: 'Grigio Indio Metallizzato',
  photo_url: 'https://cdn.example.com/golf-front.jpg',
  status: 'in_smontaggio',
  shop_status: 'published',
  location: 'Corsia C - Piazzola 14',
  arrival_date: '2026-11-10',
  public_description:
    'Golf VII 2.0 TDI ben tenuta, disponibile per richiesta singoli ricambi. Targa AB123CD, telaio WVWZZZAUZHW123456.',
  notes: 'Ritirata da Mario Rossi (tel 3331234567) - costo demolizione € 450',
  created_at: '2026-11-10T09:00:00Z',
  updated_at: '2026-11-12T15:30:00Z',
};

// ---------------------------------------------------------------------------
// 1. PRIVACY & SICUREZZA PAYLOAD PUBBLICO SHOP
// ---------------------------------------------------------------------------
console.log('\n[1] Test Privacy & Redazione Dati Riservati (Targa / VIN / Note / Piazzale)');
{
  const safePayload = buildPrivacySafeShopPayload(baseVehicle);

  // L'oggetto pubblico non deve contenere mai proprietà riservate
  const record = safePayload as unknown as Record<string, unknown>;
  assert.strictEqual('plate' in record, false, 'Il payload Shop non deve avere il campo plate');
  assert.strictEqual('vin' in record, false, 'Il payload Shop non deve avere il campo vin');
  assert.strictEqual('location' in record, false, 'Il payload Shop non deve esporre la corsia di piazzale');
  assert.strictEqual('notes' in record, false, 'Il payload Shop non deve esporre le note interne');

  // Eventuali riferimenti a targa/VIN finiti per errore nella descrizione pubblica vengono oscurati
  assert.ok(safePayload.public_description, 'La descrizione pubblica deve essere presente');
  assert.ok(
    !safePayload.public_description!.includes('AB123CD'),
    'La targa non deve comparire nella descrizione pubblica'
  );
  assert.ok(
    !safePayload.public_description!.includes('WVWZZZAUZHW123456'),
    'Il numero di telaio VIN non deve comparire nella descrizione pubblica'
  );
  assert.ok(
    safePayload.public_description!.includes('[dato riservato]'),
    'I riferimenti sensibili redatti devono essere sostituiti dal segnaposto sicuro'
  );

  // Verifica generatore descrizione pubblica automatica
  const autoDesc = generatePublicVehicleDescription(baseVehicle);
  assert.ok(autoDesc.includes('Volkswagen Golf 2.0 TDI 150 CV Highline'));
  assert.ok(autoDesc.includes('1968 cc'));
  assert.ok(autoDesc.includes('138.400 km') || autoDesc.includes('138,400 km'));
  assert.ok(!autoDesc.includes('AB123CD'), 'Descrizione auto-generata priva di targa');
  assert.ok(!autoDesc.includes('WVWZZZAUZHW123456'), 'Descrizione auto-generata priva di VIN');
  assert.ok(!autoDesc.includes('Mario Rossi'), 'Descrizione auto-generata priva di note interne');

  console.log('  ✓ Redazione targa, VIN, piazzale e dati proprietario precedente: OK');
}

// ---------------------------------------------------------------------------
// 2. CODICE INTERNO DISTINTO DAL CATALOGO & CHILOMETRAGGIO LEGACY
// ---------------------------------------------------------------------------
console.log('\n[2] Test Codice Interno Veicolo Fisico e Compatibilità Chilometraggio');
{
  const generatedCode = generateInternalVehicleCode(new Date('2026-05-01T10:00:00Z'));
  assert.match(generatedCode, /^VD-2026-[A-F0-9]{6}$/, 'Il codice interno deve avere formato VD-YYYY-HEX');

  const resolvedFromColumn = getVehicleInternalCode(baseVehicle);
  assert.strictEqual(resolvedFromColumn, 'VD-2026-88F3B2');
  assert.notStrictEqual(resolvedFromColumn, baseVehicle.catalog_vehicle_id);

  const legacyVehicleWithoutInternalCode: SellerVehicle = {
    ...baseVehicle,
    internal_code: null,
    mileage: null,
    notes: 'Arrivo bisarca · [Km: 192.500] · Carrozzeria integra',
  };
  assert.strictEqual(
    getVehicleInternalCode(legacyVehicleWithoutInternalCode),
    'VD-2026-88F3B2',
    'Deve ricavare un ID interno deterministico distinto dal catalogo anche prima della migrazione'
  );
  assert.strictEqual(
    extractVehicleMileage(legacyVehicleWithoutInternalCode),
    192500,
    'Deve estrarre il chilometraggio anche dal formato note legacy'
  );

  console.log('  ✓ Identificativo fisico distinto da catalog_vehicle_id e lettura km legacy: OK');
}

// ---------------------------------------------------------------------------
// 3. STATI PUBBLICAZIONE VEICOLO SU AUTOPIA SHOP
// ---------------------------------------------------------------------------
console.log('\n[3] Test Stati Pubblicazione Autopia Shop (4 stati distinti)');
{
  assert.strictEqual(normalizeShopVehicleStatus('published'), 'published');
  assert.strictEqual(normalizeShopVehicleStatus('unavailable'), 'unavailable');
  assert.strictEqual(normalizeShopVehicleStatus('archived'), 'archived');
  assert.strictEqual(normalizeShopVehicleStatus('draft'), 'draft');
  assert.strictEqual(normalizeShopVehicleStatus(null), 'draft');
  assert.strictEqual(normalizeShopVehicleStatus('unknown_value'), 'draft');
  console.log('  ✓ Normalizzazione stati Shop (draft / published / unavailable / archived): OK');
}

// ---------------------------------------------------------------------------
// 4. CHECKLIST COMPONENTI ANCORA DA CATALOGARE (SOLO PROMEMORIA INTERNO)
// ---------------------------------------------------------------------------
console.log('\n[4] Test Collegamento Ricambi & Componenti da Catalogare');
{
  const extractedParts: InventoryItem[] = [
    {
      id: 'part-1',
      seller_id: 'seller-001',
      title: 'Alternatore',
      oem_code: '03L903023F',
      internal_code: 'RIC-1',
      description: null,
      internal_notes: null,
      price: 120,
      quantity: 1,
      reserved_quantity: 0,
      sold_quantity: 0,
      condition: 'buono',
      status: 'available',
      side: null,
      position_note: 'A1',
      pickup_available: true,
      shipping_available: true,
      shipping_cost: 12,
      seller_vehicle_id: baseVehicle.id,
      source_vehicle_id: baseVehicle.catalog_vehicle_id,
      created_at: '2026-11-11T10:00:00Z',
      updated_at: '2026-11-11T10:00:00Z',
    },
  ];

  const checklist = computeUncataloguedChecklist(extractedParts);
  assert.ok(checklist.length > 0, 'Deve generare la checklist delle categorie di riferimento');

  const motorGroup = checklist.find((g) => g.alreadyExtractedCount > 0);
  assert.ok(motorGroup, 'Almeno una categoria deve riconoscere il ricambio già estratto');
  const stillHasAlternatore = checklist.some((g) =>
    g.remainingItems.some((item) => item.name.toLowerCase() === 'alternatore')
  );
  assert.strictEqual(
    stillHasAlternatore,
    false,
    'Un componente già estratto non deve risultare tra quelli ancora da catalogare'
  );
  console.log('  ✓ Esclusione automatica ricambi già estratti senza creare annunci automatici: OK');
}

// ---------------------------------------------------------------------------
// 5. STATI RICHIESTE CLIENTI & VALIDAZIONE MEDIA
// ---------------------------------------------------------------------------
console.log('\n[5] Test Flusso Richieste Clienti, Validazione Foto e Fallback Schema');
{
  assert.strictEqual(normalizeInquiryStatus('new'), 'new');
  assert.strictEqual(normalizeInquiryStatus('in_progress'), 'in_progress');
  assert.strictEqual(normalizeInquiryStatus('replied'), 'replied');
  assert.strictEqual(normalizeInquiryStatus('closed'), 'closed');
  assert.strictEqual(normalizeInquiryStatus(undefined), 'new');

  assert.deepStrictEqual(getAllowedNextInquiryStatuses('new'), ['in_progress', 'replied', 'closed']);
  assert.deepStrictEqual(getAllowedNextInquiryStatuses('closed'), ['in_progress']);

  const invalidTypeFile = { type: 'application/pdf', size: 1024 } as unknown as File;
  const invalidTypeRes = validateVehicleImageFile(invalidTypeFile);
  assert.strictEqual(invalidTypeRes.valid, false, 'Deve bloccare file non immagine (es. PDF)');
  assert.ok(invalidTypeRes.error);

  const tooBigFile = { type: 'image/jpeg', size: 20 * 1024 * 1024 } as unknown as File;
  const tooBigRes = validateVehicleImageFile(tooBigFile);
  assert.strictEqual(tooBigRes.valid, false, 'Deve bloccare immagini superiori a 10 MB');
  assert.ok(tooBigRes.error);

  const validJpeg = { type: 'image/jpeg', size: 512 * 1024 } as unknown as File;
  assert.deepStrictEqual(validateVehicleImageFile(validJpeg), { valid: true });

  assert.strictEqual(
    isSchemaMissingError({ message: 'relation "public.seller_vehicle_images" does not exist', code: '42P01' }),
    true
  );
  assert.strictEqual(
    isSchemaMissingError({ message: 'permission denied for table seller_vehicles', code: '42501' }),
    false
  );

  console.log('  ✓ Workflow richieste clienti, validazione foto e rilevamento migrazione: OK');
}

console.log('\n===============================================================');
console.log(' TUTTI I TEST VEICOLI COMPLETI SUPERATI CON SUCCESSO!');
console.log('===============================================================\n');

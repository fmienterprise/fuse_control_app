import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EVIDENCE_MAX_BYTES,
  EVIDENCE_MAX_FILES,
  canConfirmStoreDelivery,
  evidenceDownloadUrl,
  evidenceUploadUrl,
  formatEvidenceSize,
  uploadOrderEvidence,
  validateEvidenceFiles,
} from './delivery-evidence.ts';

test('validateEvidenceFiles accepts up to 3 image files within 5 MB each', () => {
  const res = validateEvidenceFiles([
    { name: 'acta.jpg', type: 'image/jpeg', size: 120_000 },
    { name: 'dni.png', type: 'image/png', size: EVIDENCE_MAX_BYTES },
    { name: 'firma.webp', type: 'image/webp', size: 42_000 },
  ]);
  assert.deepEqual(res, { ok: true });
});

test('validateEvidenceFiles rejects empty list, >3 files, >5MB, empty file, and non-image mime', () => {
  assert.equal(validateEvidenceFiles([]).ok, false);

  const fourFiles = Array.from({ length: EVIDENCE_MAX_FILES + 1 }, (_, i) => ({
    name: `img-${i}.png`,
    type: 'image/png',
    size: 1024,
  }));
  const tooMany = validateEvidenceFiles(fourFiles);
  assert.equal(tooMany.ok, false);

  const tooManyWithExisting = validateEvidenceFiles(
    [{ name: 'extra.png', type: 'image/png', size: 1024 }],
    EVIDENCE_MAX_FILES,
  );
  assert.equal(tooManyWithExisting.ok, false);

  const tooBig = validateEvidenceFiles([
    { name: 'huge.jpg', type: 'image/jpeg', size: EVIDENCE_MAX_BYTES + 1 },
  ]);
  assert.equal(tooBig.ok, false);

  const emptyFile = validateEvidenceFiles([
    { name: 'empty.png', type: 'image/png', size: 0 },
  ]);
  assert.equal(emptyFile.ok, false);

  const nonImage = validateEvidenceFiles([
    { name: 'acta.pdf', type: 'application/pdf', size: 2048 },
  ]);
  assert.equal(nonImage.ok, false);
});

test('canConfirmStoreDelivery blocks submit when uploadedCount === 0 or dniChecked === false', () => {
  assert.equal(canConfirmStoreDelivery({ dniChecked: true, uploadedCount: 0 }), false);
  assert.equal(canConfirmStoreDelivery({ dniChecked: false, uploadedCount: 1 }), false);
  assert.equal(canConfirmStoreDelivery({ dniChecked: true, uploadedCount: 1, busy: true }), false);
  assert.equal(canConfirmStoreDelivery({ dniChecked: true, uploadedCount: 1 }), true);
});

test('evidence URL helpers encode orderNumber and fileId safely', () => {
  assert.equal(evidenceUploadUrl('#1725'), '/api/shipping/shipments/%231725/evidence');
  assert.equal(
    evidenceDownloadUrl('#1725', 'ev-1'),
    '/api/shipping/shipments/%231725/evidence/ev-1',
  );
});

test('uploadOrderEvidence sends multipart POST with field "files" and surfaces backend errors', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fakeFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'acta.png', {
    type: 'image/png',
  });

  const okRes = await uploadOrderEvidence({
    orderNumber: '#1725',
    files: [fakeFile],
    fetchFn: async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(
        JSON.stringify({ uploaded: [{ fileId: 'ev-1', fileName: 'acta.png', size: 4 }] }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/shipping/shipments/%231725/evidence');
  assert.equal(calls[0].init?.method, 'POST');
  assert.equal(calls[0].init?.credentials, 'include');
  const fd = calls[0].init?.body as FormData;
  assert.ok(fd instanceof FormData);
  assert.equal(fd.getAll('files').length, 1);
  assert.deepEqual(okRes.uploaded, [{ fileId: 'ev-1', fileName: 'acta.png', size: 4 }]);

  await assert.rejects(
    uploadOrderEvidence({
      orderNumber: '#1725',
      files: [fakeFile],
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            message: 'EVIDENCE_STORAGE_UNAVAILABLE: almacenamiento no disponible',
          }),
          { status: 503, headers: { 'content-type': 'application/json' } },
        ),
    }),
    /EVIDENCE_STORAGE_UNAVAILABLE/,
  );
});

test('formatEvidenceSize formats bytes, KB, and MB cleanly', () => {
  assert.equal(formatEvidenceSize(512), '512 B');
  assert.equal(formatEvidenceSize(2048), '2.0 KB');
  assert.equal(formatEvidenceSize(2 * 1024 * 1024), '2.00 MB');
});

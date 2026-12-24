import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  emitOlvaShipmentWithDetails,
} from './olva-emission';
import {
  applySenderEnv,
  baseEmissionDetails,
  baseEmissionInput,
  clearSenderEnv,
  createMockRegistry,
} from './olva-shipping.harness';
import {
  DocumentStorageService,
  isDataUri,
} from '../../infrastructure/document-storage.service';

const LABEL_B64 = 'JVBERi0xLjQ=';
const LABEL_BYTES = Buffer.from(LABEL_B64, 'base64');
const GUIDE = '01439999-26';

const makeLogger = () =>
  ({ warn: jest.fn(), error: jest.fn(), log: jest.fn() } as any);

describe('emitOlvaShipmentWithDetails — Fase 1: el rótulo PDF va al storage, jamás a una columna DB', () => {
  let tmpDir: string;
  let storage: DocumentStorageService;

  beforeEach(async () => {
    applySenderEnv();
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fuse-olva-emission-'));
    storage = new DocumentStorageService(tmpDir);
  });

  afterEach(async () => {
    clearSenderEnv();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('persists the label in the storage and returns a shipping-docs reference (never a data: URI)', async () => {
    const registry = createMockRegistry();

    const result = await emitOlvaShipmentWithDetails(
      registry,
      makeLogger(),
      baseEmissionInput,
      baseEmissionDetails,
      storage,
    );

    expect(result.success).toBe(true);
    expect(result.guideNumber).toBe(GUIDE);
    expect(result.documentUrl).toMatch(new RegExp(`^shipping-docs/${GUIDE}/[a-f0-9]{64}\\.pdf$`));
    expect(isDataUri(result.documentUrl)).toBe(false);

    const key = String(result.documentUrl).replace(/^shipping-docs\//, '');
    const onDisk = await storage.get(key);
    expect(onDisk).not.toBeNull();
    expect(Buffer.compare(onDisk!, LABEL_BYTES)).toBe(0);
  });

  it('keeps the guide (success) but stores no document when no storage is wired — never a data: URI fallback', async () => {
    const registry = createMockRegistry();

    const result = await emitOlvaShipmentWithDetails(
      registry,
      makeLogger(),
      baseEmissionInput,
      baseEmissionDetails,
    );

    expect(result.success).toBe(true);
    expect(result.guideNumber).toBe(GUIDE);
    expect(result.documentUrl).toBeUndefined();
  });

  it('keeps the previous behavior when the label download fails: guide emitted, no document', async () => {
    const registry = createMockRegistry();
    registry.downloadLabel.mockRejectedValue(new Error('WAF 202'));

    const result = await emitOlvaShipmentWithDetails(
      registry,
      makeLogger(),
      baseEmissionInput,
      baseEmissionDetails,
      storage,
    );

    expect(result.success).toBe(true);
    expect(result.documentUrl).toBeUndefined();
  });

  it('passes through a plain http(s) label URL unchanged (no base64 involved)', async () => {
    const registry = createMockRegistry();
    registry.downloadLabel.mockResolvedValue({ url: 'https://labels.example.com/x.pdf' } as any);

    const result = await emitOlvaShipmentWithDetails(
      registry,
      makeLogger(),
      baseEmissionInput,
      baseEmissionDetails,
      storage,
    );

    expect(result.documentUrl).toBe('https://labels.example.com/x.pdf');
    expect(await fs.readdir(tmpDir)).toHaveLength(0);
  });
});

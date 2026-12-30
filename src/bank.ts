import { hash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { loadDetector } from 'lmfpd-sdk';
import { z } from 'zod';

const base = 'https://lm.ikale.io/data/';
const binary = 'shared_detector.bin';
const manifest = 'unified_bank.json';
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const schema = z.object({
  schema: z.literal('lmfpd-data-v1'),
  detector_schema: z.literal('shared-detector-v2'),
  built_at: z.iso.datetime(),
  models: z.array(z.object({ id: z.string(), family: z.string() }).passthrough()).min(1),
  files: z.object({ [binary]: z.object({
    parts: z.array(z.string().regex(/^shared_detector\.bin\.[a-f0-9]+\.\d+\.zst$/)).min(1).max(16),
    bytes: z.number().int().positive().max(64 * 1024 ** 2),
    sha256: digest
  }) })
}).passthrough();
const pointer = z.object({
  active: z.string().uuid(), previous: z.string().uuid().optional(), checked: z.number()
});
type State = z.infer<typeof pointer>;

async function download(path: string, limit: number) {
  const response = await fetch(base + path, { signal: AbortSignal.timeout(30000), redirect: 'error' });
  if (!response.ok || !response.body) throw Error(`Dubias: HTTP ${response.status}`);
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.body) {
    limit -= chunk.length;
    if (limit < 0) throw Error('Oversized data from Dubias');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function open(dir: string) {
  const bank = schema.parse(JSON.parse(await readFile(join(dir, manifest), 'utf8')));
  if (hash('sha256', await readFile(join(dir, binary))) !== bank.files[binary].sha256)
    throw Error('Detector SHA-256 mismatch');
  const detector = await loadDetector({ source: dir });
  const result = detector.analyze([{ text: '1', expected_count: 300 }]);
  if (result.decision !== 'unscorable') throw Error('Detector self-check failed');
  return { detector, bank };
}

export class Bank {
  private current?: Awaited<ReturnType<typeof open>>;
  private state?: State;
  private pending?: Promise<string>;
  private warning?: string;
  private readonly file: string;
  constructor(private root: string, readonly offline: boolean) {
    this.file = join(root, 'current.json');
  }

  async init() {
    try {
      const state = pointer.parse(JSON.parse(await readFile(this.file, 'utf8')));
      try {
        this.current = await open(join(this.root, state.active));
        this.state = state;
      } catch (error) {
        if (!state.previous) throw error;
        this.current = await open(join(this.root, state.previous));
        this.state = { active: state.previous, checked: 0 };
        this.warning = 'Recovered previous bank';
      }
    } catch (error) {
      this.warning = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'No cached bank' : String(error);
    }
  }

  refreshIfDue() {
    if (!this.offline && Date.now() - (this.state?.checked ?? 0) >= 86400000)
      void this.update().catch(() => {}); // Failure is exposed by status.
  }

  update() {
    if (this.offline) return Promise.reject(Error('IS_YOU_OFFLINE=1: updates disabled'));
    return this.pending ??= this.sync().then(result => {
      this.warning = undefined;
      return result;
    }).catch(error => {
      this.warning = String(error).slice(0, 500);
      throw error;
    }).finally(() => { this.pending = undefined; });
  }

  private async save(state: State) {
    const temp = `${this.file}.${randomUUID()}`;
    await writeFile(temp, JSON.stringify(state));
    await rename(temp, this.file);
    this.state = state;
  }

  private async sync() {
    const next = schema.parse(JSON.parse((await download('bundle.json', 2 ** 20)).toString()));
    const file = next.files[binary];
    const old = this.current?.bank;
    if (old && Date.parse(next.built_at) < Date.parse(old.built_at)) throw Error('Rejected older bank');
    if (this.state && old?.built_at === next.built_at && old.files[binary].sha256 === file.sha256) {
      await this.save({ ...this.state, checked: Date.now() });
      return 'unchanged';
    }
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const temp = await mkdtemp(join(this.root, 'stage-'));
    const active = randomUUID();
    try {
      const parts: Buffer[] = [];
      let remaining = file.bytes;
      for (const part of file.parts) {
        const bytes = await download('chunks/' + part, remaining);
        remaining -= bytes.length;
        parts.push(bytes);
      }
      if (remaining) throw Error('Incomplete detector');
      const bytes = zstdDecompressSync(Buffer.concat(parts), { maxOutputLength: 128 * 1024 ** 2 });
      await writeFile(join(temp, binary), bytes);
      await writeFile(join(temp, manifest), JSON.stringify(next));
      const candidate = await open(temp);
      const obsolete = this.state?.previous;
      await rename(temp, join(this.root, active));
      await this.save({ active, previous: this.state?.active, checked: Date.now() });
      this.current = candidate;
      if (obsolete) await rm(join(this.root, obsolete), { recursive: true, force: true }).catch(() => {});
      return 'installed';
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }

  async get() {
    if (!this.current) await this.update();
    return this.current!.detector;
  }

  status(list = false) {
    const b = this.current?.bank;
    return {
      engine: 'Dubias', source: base, offline: this.offline, updating: !!this.pending,
      ready: !!b, built_at: b?.built_at, sha256: b?.files[binary].sha256,
      checked_at: this.state?.checked ? new Date(this.state.checked).toISOString() : null,
      model_count: b?.models.length, family_count: new Set(b?.models.map(m => m.family)).size,
      models: list ? b?.models.map(m => m.id) : undefined, warning: this.warning
    };
  }
}

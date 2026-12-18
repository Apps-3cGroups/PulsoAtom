import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import { AppError } from './errors.js';

const expired = () => new AppError(404, 'La exportación ya no está disponible. Genera un Excel nuevo desde el listado.', 'EXPORT_NOT_FOUND');
const active = job => ['queued', 'reading', 'writing'].includes(job.status);
const publicJob = job => ({ id: job.id, status: job.status, total: job.total, processed: job.processed, flags: job.flags,
  filename: job.filename, createdAt: job.createdAt, expiresAt: new Date(job.expiresAt).toISOString(), error: job.error });
const safeCodes = new Set(['EXPORT_SOURCE_CHANGED', 'EMPTY_EXPORT', 'EXPORT_TIMEOUT', 'EXPORT_TOO_LARGE', 'EXPORT_ROW_LIMIT', 'REVIEW_SELECTION_INCOMPLETE', 'REVIEW_SELECTION_NOT_FOUND']);

// One API process owns these temporary downloads. Restarting it expires jobs;
// only private UUID-named XLSX files in this dedicated directory are cleaned up.
export class ConversationExportJobs {
  constructor({ directory, generate, ttlMs = 30 * 60 * 1000, timeoutMs = 15 * 60 * 1000, now = () => Date.now() }) {
    Object.assign(this, { directory, generate, ttlMs, timeoutMs, now });
    this.jobs = new Map(); this.running = null; this.closed = false;
  }
  async initialize() {
    if (!this.initializing) this.initializing = mkdir(this.directory, { recursive: true, mode: 0o700 }).then(async () => {
      for (const name of await readdir(this.directory)) {
        if (!/^[0-9a-f-]{36}\.xlsx$/.test(name)) continue;
        const filename = path.join(this.directory, name), info = await stat(filename);
        if (info.isFile() && this.now() - info.mtimeMs > this.ttlMs) await unlink(filename);
      }
    });
    await this.initializing;
  }
  async removeFile(job) { await unlink(job.path).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  async cleanup() {
    for (const [id, job] of this.jobs) if (this.now() >= job.expiresAt) {
      clearTimeout(job.timer); job.controller.abort(); this.jobs.delete(id); await this.removeFile(job);
    }
  }
  async create(user, input) {
    if (this.closed) throw new AppError(503, 'El servicio se está reiniciando. Intenta nuevamente.', 'EXPORT_UNAVAILABLE');
    await this.initialize(); await this.cleanup();
    if ([...this.jobs.values()].some(job => job.userId === user.id && active(job))) throw new AppError(409, 'Ya estás preparando un Excel. Espera a que termine o cancélalo.', 'EXPORT_ALREADY_RUNNING');
    if ([...this.jobs.values()].filter(active).length >= 3 || this.jobs.size >= 30) throw new AppError(429, 'Hay varias exportaciones en curso. Intenta nuevamente en unos minutos.', 'EXPORT_BUSY');
    const id = randomUUID(), createdAt = new Date(this.now()).toISOString();
    const job = { id, userId: user.id, input: structuredClone(input), controller: new AbortController(), status: 'queued', total: null, processed: 0, flags: 0,
      path: path.join(this.directory, `${id}.xlsx`), filename: `pulso-conversaciones-${createdAt.replace(/[-:]/g, '').slice(0, 15)}.xlsx`, createdAt, expiresAt: this.now() + this.ttlMs };
    this.jobs.set(id, job);
    job.timer = setTimeout(() => { job.controller.abort(); this.jobs.delete(id); void this.removeFile(job).catch(() => {}); }, this.ttlMs); job.timer.unref();
    this.wake(); return publicJob(job);
  }
  get(id, user) {
    const job = this.jobs.get(id);
    if (!job || job.userId !== user.id || this.now() >= job.expiresAt) throw expired();
    if (job.input.includeCustomer && user.role !== 'admin') throw expired();
    if (job.input.query.modelProfileId && user.role !== 'admin') throw new AppError(403, 'La consulta por modelo está disponible solo en administración.', 'FORBIDDEN');
    return job;
  }
  status(id, user) { return publicJob(this.get(id, user)); }
  async cancel(id, user) {
    const job = this.get(id, user), running = ['reading', 'writing'].includes(job.status);
    job.controller.abort(); job.status = 'cancelled'; job.exposures = [];
    if (!running) await this.removeFile(job); return publicJob(job);
  }
  wake() {
    if (this.running || this.closed) return;
    this.running = this.drain().catch(() => console.error('No se pudo completar la limpieza de una exportación.'))
      .finally(() => { this.running = null; if (!this.closed && [...this.jobs.values()].some(job => job.status === 'queued')) this.wake(); });
  }
  async drain() {
    for (;;) {
      const job = [...this.jobs.values()].find(value => value.status === 'queued');
      if (!job || this.closed) return;
      job.status = 'reading';
      const timeout = setTimeout(() => job.controller.abort(new AppError(408, 'La exportación tardó demasiado. Reduce el período e inténtalo de nuevo.', 'EXPORT_TIMEOUT')), this.timeoutMs); timeout.unref();
      const stream = createWriteStream(job.path, { flags: 'wx', mode: 0o600 });
      stream.on('error', error => job.controller.abort(error));
      const abort = () => stream.destroy(); job.controller.signal.addEventListener('abort', abort, { once: true });
      // Bound temporary disk use without silently dropping rows.
      const sizeWatch = setInterval(() => {
        if (stream.bytesWritten > 200 * 1024 * 1024) job.controller.abort(new AppError(422, 'El archivo supera el tamaño permitido. Divide la descarga por período o país.', 'EXPORT_TOO_LARGE'));
      }, 1000); sizeWatch.unref();
      try {
        const result = await this.generate({ ...job.input, userId: job.userId, generatedAt: job.createdAt, stream, signal: job.controller.signal,
          onProgress: progress => { if (!job.controller.signal.aborted) { Object.assign(job, progress); if (progress.phase) job.status = progress.phase; } } });
        job.controller.signal.throwIfAborted();
        job.exposures = result.exposures; job.status = 'ready';
      } catch (caught) {
        const error = job.controller.signal.reason || caught;
        if (job.status !== 'cancelled') { job.status = 'failed'; job.error = { code: safeCodes.has(error?.code) ? error.code : 'EXPORT_FAILED',
          message: safeCodes.has(error?.code) ? error.message : 'No se pudo preparar el Excel. Inténtalo nuevamente.' }; }
        stream.destroy(); await finished(stream, { cleanup: true }).catch(() => {}); await this.removeFile(job); job.exposures = [];
      } finally {
        clearTimeout(timeout); clearInterval(sizeWatch); job.controller.signal.removeEventListener('abort', abort);
      }
    }
  }
  async close() {
    this.closed = true;
    for (const job of this.jobs.values()) { clearTimeout(job.timer); job.controller.abort(); }
    await this.running;
    await Promise.all([...this.jobs.values()].map(job => this.removeFile(job))); this.jobs.clear();
  }
}

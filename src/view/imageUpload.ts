/** Image clipboard conversion and per-editor upload lifecycle. */
import type { Attrs, BlockId } from '../core/types';
import type { PluginEditor } from '../core/plugin/Plugin';
import { createTransaction } from '../core/state/Transaction';

export type UploadStatus = 'pending' | 'success' | 'error';

export interface UploadState {
  readonly status: UploadStatus;
  /** 0–1 (0%–100%), meaningful only when status==='pending'. */
  readonly progress: number;
  /** Error message, meaningful only when status==='error'. */
  readonly error?: string;
  /** Original file so retry can re-upload it. */
  readonly file?: File;
  /** Temporary preview URL (object URL for local preview only).
   *  NOT saved to the document. */
  readonly tempPreviewUrl?: string;
  /** Block attributes to apply on success (width/height detected from file). */
  readonly pendingAttrs?: { width?: number; height?: number };
  /** AbortController for the in-flight upload. Aborted when the block is
   *  removed or the editor is unmounted. */
  readonly controller?: AbortController;
}

/** Read unique image files from an OS drag/paste data transfer. */
export function collectImageFilesFromDataTransfer(data: DataTransfer): File[] {
  if (!Array.from(data.types ?? []).includes('Files')) return [];

  const files: File[] = [];
  const seen = new Set<string>();
  const append = (file: File | null): void => {
    if (!file?.type.startsWith('image/')) return;
    const key = `${file.name}:${file.size}:${file.type}`;
    if (seen.has(key)) return;
    seen.add(key);
    files.push(file);
  };

  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === 'file') append(item.getAsFile());
  }
  for (const file of Array.from(data.files ?? [])) append(file);

  return files;
}

/** UploadResult: the final outcome handed back from the upload handler
 *  (either an external `UploadImageHandler` injected via
 *  `createImageExtension({ upload })`, or the internal `mockUpload`). */
export interface UploadResult {
  readonly url: string;
  readonly width?: number;
  readonly height?: number;
  readonly alt?: string;
  readonly title?: string;
  /** Optional server-managed file identifier (integer). When provided,
   *  the `image-upload` plugin tracks references and invokes
   *  `createImageExtension({ onFileCleanup })` when the last block
   *  referencing this fileId is removed. */
  readonly fileId?: number;
}

/**
 * The public-facing result type returned by the `UploadImageHandler`
 * passed to `createImageExtension({ upload })`. Identical to
 * `UploadResult` but exported under a separate name so consumers have
 * a clean public API type.
 */
export interface ImageUploadResult {
  readonly url: string;
  readonly width?: number;
  readonly height?: number;
  readonly alt?: string;
  readonly title?: string;
  /** Optional server-managed file identifier (integer). When provided,
   *  the `image-upload` plugin tracks references and invokes
   *  `createImageExtension({ onFileCleanup })` when the last block
   *  referencing this fileId is removed. */
  readonly fileId?: number;
}

/**
 * The `UploadImageHandler` signature. Consumers inject an upload
 * function via `createImageExtension({ upload })`: the editor no
 * longer carries an `uploadImage` prop.
 *
 * The function receives:
 *   - name:      the original file name (file.name)
 *   - file:      the File object to upload
 *   - controller: AbortController: the editor will call .abort() if the
 *                 image block is removed or the editor is unmounted
 *   - onProgress:  callback to report progress as 0–100
 *
 * The function must return a Promise that resolves with the final uploaded
 * URL (and optional dimensions/metadata) or rejects with an error.
 */
export type UploadImageHandler = (
  name: string,
  file: File,
  controller: AbortController,
  onProgress: (percent: number) => void,
) => Promise<ImageUploadResult>;

/** Convenience alias: UploadProgress = pct 0-1 callback. */
export type UploadProgress = (progress01: number) => void;
//  UploadProgressFn is defined below. DO NOT re-declare it here to avoid
//  TS2300 duplicate-identifier errors.

type UploadListener = (id: BlockId, state: UploadState | null) => void;

/** Transient resources for one editor. The instance survives document replacement
 * so mounted image components keep their subscriptions when a block ID is reused. */
export class ImageUploads {
  handler: UploadImageHandler | null = null;
  private readonly states = new Map<BlockId, UploadState>();
  private readonly listeners = new Set<UploadListener>();
  private readonly previewUrls = new Set<string>();

  // History retains the original insertion attrs. Replaying them reuses a
  // completed upload, or restarts one cancelled by undo, without another undo item.
  private readonly restoring = new Map<BlockId, AbortController>();
  private pasted = new WeakMap<Attrs, { source: File | string; result?: UploadResult }>();

  preparePaste(attrs: Attrs, source: File | string): void {
    this.pasted.set(attrs, { source });
  }

  resumePaste(editor: PluginEditor, id: BlockId, attrs: Attrs): void {
    const job = this.pasted.get(attrs);
    if (!job) return;
    this.cancel(id);
    const attempt = new AbortController();
    this.restoring.set(id, attempt);
    queueMicrotask(async () => {
      try {
        if (attempt.signal.aborted || editor.getState().doc.blocks.get(id)?.attrs !== attrs) return;
        const commit = (result: UploadResult) => {
          const block = editor.getState().doc.blocks.get(id);
          if (block?.type !== 'image' || this.pasted.get(attrs) !== job) return;
          job.result = result;
          const next = { ...block.attrs, src: result.url };
          for (const key of ['width', 'height', 'alt', 'title', 'fileId'] as const) {
            if (result[key] !== undefined) Object.assign(next, { [key]: result[key] });
          }
          editor.dispatch(createTransaction().setAttrs(id, next).addToHistory(false).build());
        };
        if (job.result) return commit(job.result);
        const file = typeof job.source === 'string' ? await srcToFile(job.source, undefined, attempt.signal) : job.source;
        if (!file || attempt.signal.aborted) return;
        this.restoring.delete(id);
        await this.upload(id, file, commit);
      } finally {
        if (this.restoring.get(id) === attempt) this.restoring.delete(id);
      }
    });
  }

  get(id: BlockId): UploadState | null {
    return this.states.get(id) ?? null;
  }

  subscribe(listener: UploadListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  set(id: BlockId, state: UploadState | null): void {
    if (state) this.states.set(id, state);
    else this.states.delete(id);
    for (const listener of this.listeners) listener(id, state);
  }

  cancel(id: BlockId): void {
    this.restoring.get(id)?.abort();
    this.restoring.delete(id);
    const state = this.get(id);
    if (!state) return;
    state.controller?.abort();
    if (state.tempPreviewUrl) URL.revokeObjectURL(state.tempPreviewUrl);
    this.set(id, null);
  }

  reset(): void {
    for (const id of this.restoring.keys()) this.cancel(id);
    for (const id of this.states.keys()) this.cancel(id);
    for (const url of this.previewUrls) URL.revokeObjectURL(url);
    this.previewUrls.clear();
    this.handler = null;
    this.pasted = new WeakMap();
  }

  async upload(id: BlockId, file: File, commit: (result: UploadResult) => void): Promise<void> {
    this.cancel(id);
    const controller = new AbortController();
    const preview = URL.createObjectURL(file);
    const state: UploadState = { status: 'pending', progress: 0, file, controller, tempPreviewUrl: preview };
    this.set(id, state);
    const image = typeof document === 'undefined' ? null : document.createElement('img');
    if (image) image.src = preview;
    const progress = (percent: number) => {
      if (controller.signal.aborted || this.get(id)?.controller !== controller) return;
      this.set(id, { ...state, progress: Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0)) / 100 });
    };
    let onAbort: () => void = () => {};
    const cancelled = new Promise<null>((resolve) => {
      onAbort = () => resolve(null);
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const request = this.handler
        ? this.handler(file.name, file, controller, progress)
        : previewUpload(file, preview, controller.signal, progress);
      const result = await Promise.race([request, cancelled]);
      if (!result || controller.signal.aborted) return;
      if (result.url === preview) this.previewUrls.add(preview);
      else URL.revokeObjectURL(preview);
      this.set(id, null);
      commit({ ...result, width: result.width ?? (image?.naturalWidth || undefined),
        height: result.height ?? (image?.naturalHeight || undefined) });
    } catch (error) {
      if (!controller.signal.aborted) this.set(id, { ...state, status: 'error', error: String(error instanceof Error ? error.message : error) });
    } finally {
      controller.signal.removeEventListener('abort', onAbort);
    }
  }
}

function previewUpload(file: File, url: string, signal: AbortSignal, progress: (percent: number) => void): Promise<UploadResult | null> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) return reject(new Error('Not an image file'));
    const start = Date.now();
    const duration = 500 + Math.min(2500, Math.round(file.size / 2000));
    function update(): void {
      if (signal.aborted) return resolve(null);
      const fraction = Math.min(1, (Date.now() - start) / duration);
      progress(100 * (1 - (1 - fraction) ** 2));
      if (fraction < 1) setTimeout(update, 16);
      else resolve({ url });
    }
    update();
  });
}

const sessions = new WeakMap<object, ImageUploads>();
export function imageUploadsFor(editor: object): ImageUploads {
  let session = sessions.get(editor);
  if (!session) {
    session = new ImageUploads();
    sessions.set(editor, session);
  }
  return session;
}

// srcToFile: convert an <img src="..."> value to a File for upload.
// Supports data: URIs (base64), blob: URIs, and http(s):// URLs.
// ---------------------------------------------------------------------------

/**
 * Convert an image src string (from an <img> tag in pasted HTML) to a File
 * object suitable for the upload pipeline.
 *
 * - `data:image/...;base64,...` → decode base64 → Blob → File
 * - `blob:...`                  → fetch blob → File
 * - `http://` / `https://`      → fetch (may fail due to CORS) → File
 *
 * Returns null if the conversion fails (e.g. CORS, invalid data, network).
 */
export async function srcToFile(
  src: string,
  fallbackName?: string,
  signal?: AbortSignal,
): Promise<File | null> {
  if (!src) return null;

  try {
    // 1. data: URI: parse inline, no network needed.
    if (src.startsWith('data:')) {
      return dataUriToFile(src, fallbackName);
    }

    // 2. blob: URI: fetch the already-local blob.
    // 3. http(s):// URL: fetch the remote resource (may throw on CORS).
    const response = await fetch(src, { signal });
    if (!response.ok) return null;
    const blob = await response.blob();
    // Some servers return generic "application/octet-stream"; infer from URL.
    const ext = guessExtension(blob.type, src);
    const name = fallbackName
      ? ensureExtension(fallbackName, ext)
      : `image-${Date.now()}${ext}`;
    return new File([blob], name, { type: blob.type || 'image/png' });
  } catch {
    return null;
  }
}

/** Parse a `data:` URI into a File. */
function dataUriToFile(dataUri: string, fallbackName?: string): File | null {
  const match = dataUri.match(/^data:([^;,]+)?(;base64)?,(.*)$/);
  if (!match) return null;
  const [, mimeRaw, isBase64, data] = match;
  const mime = mimeRaw || 'image/png';
  const isB64 = !!isBase64;

  let bytes: Uint8Array;
  if (isB64) {
    // Decode base64 to binary.
    const binary = atob(data!);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  } else {
    // URL-encoded plain text (rare for images but technically valid).
    const text = decodeURIComponent(data!);
    bytes = new TextEncoder().encode(text);
  }

  const ext = guessExtension(mime, dataUri);
  const name = fallbackName
    ? ensureExtension(fallbackName, ext)
    : `image-${Date.now()}${ext}`;
  // Wrap in a new Blob: some TS lib targets need the cast.
  const blob = new Blob([bytes as BlobPart], { type: mime });
  return new File([blob], name, { type: mime });
}

/** Guess the file extension from mime type or URL. */
function guessExtension(mime: string, url: string): string {
  if (mime.includes('png')) return '.png';
  if (mime.includes('jpeg') || mime.includes('jpg')) return '.jpg';
  if (mime.includes('gif')) return '.gif';
  if (mime.includes('webp')) return '.webp';
  if (mime.includes('svg')) return '.svg';
  if (mime.includes('bmp')) return '.bmp';
  // Fall back to URL path extension.
  const urlMatch = url.match(/\.(png|jpe?g|gif|webp|svg|bmp)$/i);
  if (urlMatch) return `.${urlMatch[1]!.toLowerCase()}`;
  return '.png';
}

/** Ensure a filename ends with the given extension. */
function ensureExtension(name: string, ext: string): string {
  if (name.toLowerCase().endsWith(ext.toLowerCase())) return name;
  return name + ext;
}

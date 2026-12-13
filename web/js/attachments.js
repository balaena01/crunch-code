// Composer attachments: text files are inlined as <attachment> blocks, images become
// OpenAI-style image_url parts (downscaled client-side). `_name` rides along for display and
// for the server's text fallback; the server strips it before calling the model.
// TODO tags become plain text in ordinary sessions. Only GameMaster receives display.todos and looks up the ids.

import { t } from './i18n.js';

const MAX_ITEMS = 8; // files and images (TODO tags: up to MAX_TODOS more)
const MAX_TODOS = 20;
const MAX_TEXT_BYTES = 400 * 1024;
const MAX_IMAGE_SIDE = 1600;

const readAsDataURL = (file) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

const loadImage = (src) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('could not decode image'));
    img.src = src;
  });

// a small JPEG preview for the session history (the full image goes to the model)
export async function thumbnail(dataUrl, max = 220) {
  const img = await loadImage(dataUrl);
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * k));
  c.height = Math.max(1, Math.round(img.naturalHeight * k));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.72);
}

const escAttr = (s) => String(s).replace(/[&"<>]/g, (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[c]);

export class Attachments {
  constructor({ onChange, onAdded, notify }) {
    this.items = [];
    this.onChange = onChange || (() => {});
    this.onAdded = onAdded || (() => {});
    this.notify = notify || (() => {});
  }

  get count() {
    return this.items.length;
  }

  // Only files and images count against the upload limit.
  get files() {
    return this.items.filter((i) => i.kind === 'image' || i.kind === 'file');
  }

  // A display-only Codex question has no RPC to answer. Keep a removable draft
  // per question, separate from TODO ids and the user's typed text.
  toggleReply(id, question, label) {
    const i = this.items.findIndex((it) => it.kind === 'reply' && it.id === id);
    if (i >= 0 && this.items[i].name === label) return this.remove(i);
    const item = { kind: 'reply', id, question, name: label };
    if (i < 0) this.items.push(item);
    else this.items[i] = item;
    this.onAdded(item);
    this.onChange(this.items);
  }

  promptWithReplies(text, { gm = false } = {}) {
    const lines = [];
    const sent = [];
    for (const it of this.items) {
      if (it.kind === 'reply') lines.push(t('ask.card.replyText', { question: it.question, answer: it.name }));
      else if (it.kind === 'todo' && !gm) {
        const label = t(it.todoKind === 'ask' ? 'gmaster.todo.tag.ask' : 'gmaster.todo.tag.later');
        lines.push(`[${label}] ${it.name}`);
      } else sent.push(it);
    }
    return { text: [...lines, text].filter(Boolean).join('\n'), sent };
  }

  // a TODO item of GameMaster's ({ id, kind, text }) as a tag. → 'added', 'there' (already on), or 'full'
  addTodo(x) {
    if (this.items.some((i) => i.kind === 'todo' && i.id === x.id)) return 'there';
    if (this.items.filter((i) => i.kind === 'todo').length >= MAX_TODOS) return 'full';
    const item = { kind: 'todo', id: x.id, todoKind: x.kind === 'ask' ? 'ask' : 'later', name: String(x.text || '') };
    this.items.push(item);
    this.onAdded(item);
    this.onChange(this.items);
    return 'added';
  }

  // a TODO item's tag off the input (its id) → true when it was on
  removeTodo(id) {
    const i = this.items.findIndex((it) => it.kind === 'todo' && it.id === id);
    if (i < 0) return false;
    this.remove(i);
    return true;
  }

  // the TODO item pressed in GameMaster's list (gm-todo.js): on the input → off it; off → on it.
  // → 'added', 'removed', or 'full'
  toggleTodo(x) {
    if (x && this.removeTodo(x.id)) return 'removed';
    return this.addTodo(x);
  }

  // the TODO tags as the prompt's display.todos (server/sessions.js sanitizeDisplay)
  todoTags(items = this.items) {
    return items.filter((i) => i.kind === 'todo').map((i) => ({ id: i.id, kind: i.todoKind, text: i.name }));
  }

  async addFiles(list) {
    for (const file of Array.from(list || [])) {
      if (this.files.length >= MAX_ITEMS) {
        this.notify(t('att.max', { n: MAX_ITEMS }));
        break;
      }
      try {
        if (file.type.startsWith('image/')) await this.addImage(file);
        else await this.addText(file);
      } catch (err) {
        this.notify(`${file.name}: ${err.message}`);
      }
    }
  }

  async addImage(file) {
    const src = await readAsDataURL(file);
    const img = await loadImage(src);
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    let dataUrl = src;
    if (scale < 1 || file.size > 1.5 * 1024 * 1024 || !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      dataUrl = file.type === 'image/png' && w * h < 1200 * 1200 ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.86);
    }
    const item = { kind: 'image', name: file.name || 'pasted-image.png', dataUrl, w, h, bytes: Math.round((dataUrl.length * 3) / 4) };
    this.items.push(item);
    this.onAdded(item);
    this.onChange(this.items);
  }

  async addText(file) {
    if (file.size > MAX_TEXT_BYTES) throw new Error(t('att.tooBig', { size: Math.round(file.size / 1024), max: MAX_TEXT_BYTES / 1024 }));
    const text = await file.text();
    if (text.slice(0, 8192).includes('\u0000')) throw new Error(t('att.binary'));
    const item = { kind: 'file', name: file.name, text, lines: text.split(/\r?\n/).length, bytes: file.size };
    this.items.push(item);
    this.onAdded(item);
    this.onChange(this.items);
  }

  remove(i) {
    this.items.splice(i, 1);
    this.onChange(this.items);
  }

  clear() {
    this.items = [];
    this.onChange(this.items);
  }

  // message content for the API: a string, or [text, ...image_url] parts when images are attached
  buildContent(text) {
    let body = text;
    for (const f of this.items.filter((i) => i.kind === 'file')) {
      body += `\n\n<attachment name="${escAttr(f.name)}" lines="${f.lines}">\n${f.text}\n</attachment>`;
    }
    const images = this.items.filter((i) => i.kind === 'image');
    if (!images.length) return body;
    return [{ type: 'text', text: body }, ...images.map((i) => ({ type: 'image_url', image_url: { url: i.dataUrl }, _name: i.name }))];
  }
}

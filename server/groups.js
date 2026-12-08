// Session groups: named buckets for session tabs and SESSION SELECT. Saved in DATA_DIR/groups.json so every
// browser and GameMaster see the same groups. Collapse state is per browser (localStorage).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { msg } from './i18n.js';

const MAX_GROUPS = 50;
const NAME_MAX = 40;
const defaultErr = (status, key, vars = {}) => {
  const err = new Error(msg('ja', key, vars));
  err.status = status;
  err.key = key;
  err.vars = vars;
  return err;
};

const cleanName = (raw) => {
  const s = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  const a = Array.from(s);
  return a.length > NAME_MAX ? `${a.slice(0, NAME_MAX - 1).join('')}…` : a.join('');
};

export class GroupStore {
  constructor({ file, tell, httpError } = {}) {
    this.file = file;
    this.tell = tell || (() => {});
    this.httpErr = httpError || defaultErr;
    this.items = [];
    this.load();
  }

  load() {
    this.items = [];
    if (!this.file) return;
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return;
    }
    const arr = Array.isArray(raw && raw.groups) ? raw.groups : [];
    const seen = new Set();
    for (const g of arr) {
      if (!g || typeof g !== 'object' || typeof g.id !== 'string' || !/^g[0-9a-f]{8}$/.test(g.id) || seen.has(g.id)) continue;
      const name = cleanName(g.name);
      if (!name) continue;
      seen.add(g.id);
      this.items.push({
        id: g.id,
        name,
        order: Number.isFinite(Number(g.order)) ? Number(g.order) : this.items.length,
        createdAt: Number(g.createdAt) || Date.now(),
      });
    }
    this.items.sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
    this.items.forEach((g, i) => (g.order = i));
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const text = `${JSON.stringify({ v: 1, groups: this.items }, null, 2)}\n`;
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, this.file);
    } catch {
      try {
        fs.writeFileSync(this.file, text);
      } catch (err) {
        console.warn(`  ! could not save groups: ${err.message}`);
      }
    }
  }

  broadcast() {
    this.tell({ type: 'groups', groups: this.list() });
  }

  list() {
    return this.items.map((g) => ({ id: g.id, name: g.name, order: g.order, createdAt: g.createdAt }));
  }

  get(id) {
    return this.items.find((g) => g.id === id) || null;
  }

  has(id) {
    return !!this.get(id);
  }

  nameOf(id) {
    const g = this.get(id);
    return g ? g.name : null;
  }

  findByName(raw) {
    const name = cleanName(raw);
    if (!name) return null;
    const low = name.toLowerCase();
    return this.items.find((g) => g.name.toLowerCase() === low) || null;
  }

  // creates a group, or returns the existing one with the same name (case-insensitive)
  create(raw) {
    const name = cleanName(raw);
    if (!name) throw this.httpErr(400, 'err.group.name');
    const existing = this.findByName(name);
    if (existing) return { group: { ...existing }, created: false };
    if (this.items.length >= MAX_GROUPS) throw this.httpErr(400, 'err.group.limit', { n: MAX_GROUPS });
    const group = {
      id: `g${crypto.randomBytes(4).toString('hex')}`,
      name,
      order: this.items.length,
      createdAt: Date.now(),
    };
    this.items.push(group);
    this.save();
    this.broadcast();
    return { group: { ...group }, created: true };
  }

  ensure(raw) {
    const name = cleanName(raw);
    if (!name) return null;
    return this.create(name).group;
  }

  rename(id, raw) {
    const g = this.get(id);
    if (!g) throw this.httpErr(404, 'err.group.notFound');
    const name = cleanName(raw);
    if (!name) throw this.httpErr(400, 'err.group.name');
    const other = this.findByName(name);
    if (other && other.id !== g.id) throw this.httpErr(409, 'err.group.exists', { name });
    g.name = name;
    this.save();
    this.broadcast();
    return { ...g };
  }

  remove(id) {
    const i = this.items.findIndex((g) => g.id === id);
    if (i < 0) throw this.httpErr(404, 'err.group.notFound');
    this.items.splice(i, 1);
    this.items.forEach((g, idx) => (g.order = idx));
    this.save();
    this.broadcast();
    return true;
  }
}

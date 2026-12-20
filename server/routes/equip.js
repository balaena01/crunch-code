// /api/equipments…: the equipment (Issue #8: moved from server/index.js as it was). server/index.js calls equipRoute
// with deps (store, settings, harnesses, equipments, readJson, sendJson, MIME); this file does not import
// server/index.js.
import fs from 'node:fs';
import { HttpError } from '../sessions.js';
import { msg, reqLang } from '../i18n.js';
import { DEFAULT_WORKSPACE } from '../settings.js';
import { findEquipment } from '../equipments/forge.js';
import { cleanEquipmentText } from '../equipments/mcp.js';
import { designEquipment, testEquipment, installEquipment, shareForged, unpackForged, writeForged } from '../equipments/smith.js';

// ── equipment: install (after a preview the user confirms), take off, variables, tool list, share file ──
export async function equipRoute(req, res, url, p, m, { store, settings, harnesses, equipments, readJson, sendJson, MIME }) {
  try {
    if (p === '/api/equipments' && m === 'GET') return sendJson(res, 200, { equipments: equipments.list(), running: equipments.pool.status(), max: equipments.pool.max });
    // a share file of a forged equipment carries its design: the confirmation gets the whole server file
    const forged = (text) => {
      try {
        return unpackForged(text);
      } catch (e) {
        throw new HttpError(400, e.message, e.key);
      }
    };
    if (p === '/api/equipments/preview' && m === 'POST') {
      const body = await readJson(req, 4 * 1024 * 1024);
      const fx = forged(body.text);
      const items = equipments.preview(fx ? fx.text : body.text, { name: body.name });
      if (fx) items[0] = { ...items[0], forged: true, code: fx.code, tools: fx.spec.tools.map((x) => ({ name: x.name, description: x.description, readOnly: x.readOnly })) };
      return sendJson(res, 200, { items });
    }
    // the forge: a model looks up an existing MCP server by name and proposes its config (nothing is installed)
    const forgeModel = (body) => {
      let ses = null;
      try {
        ses = body.sessionId ? store.get(String(body.sessionId)) : null;
      } catch {
        ses = null;
      }
      const model = settings.resolve((body.modelRef && String(body.modelRef)) || (ses && ses.modelRef) || settings.defaultModel || '');
      if (!model || !model.ready) throw new HttpError(400, 'no ready model', 'err.forge.model');
      return { model, ses };
    };
    // the forge, "make new": a model designs a small MCP server; the app assembles it, tests it when the user
    // presses test, and installs it (server/equipments/smith.js)
    if (p === '/api/equipments/forge/design' && m === 'POST') {
      const body = await readJson(req, 512 * 1024);
      const { model, ses } = forgeModel(body);
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 4 * 60 * 1000);
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });
      try {
        const r = await designEquipment({ want: body.want, previous: body.previous || null, fix: body.fix || '', results: body.results || null, model, harnesses, workspace: (ses && ses.workspace) || settings.lastWorkspace || DEFAULT_WORKSPACE, signal: ac.signal, lang: reqLang(req) });
        if (r.error) throw new HttpError(r.error === 'err.forge.want' ? 400 : 502, r.error, r.error, r.vars);
        return sendJson(res, 200, r);
      } finally {
        clearTimeout(timer);
      }
    }
    if (p === '/api/equipments/forge/test' && m === 'POST') {
      const body = await readJson(req, 512 * 1024);
      return sendJson(res, 200, await testEquipment({ spec: body.spec, values: body.values || {} }));
    }
    if (p === '/api/equipments/forge/install' && m === 'POST') {
      const body = await readJson(req, 512 * 1024);
      const ids = installEquipment({ spec: body.spec, equipments, replace: body.replace === true });
      const values = Object.fromEntries(Object.entries(body.values || {}).filter(([, v]) => typeof v === 'string' && v));
      if (Object.keys(values).length) equipments.setEnv(ids[0], values);
      return sendJson(res, 201, { ids, equipments: equipments.list() });
    }
    if (p === '/api/equipments/find' && m === 'POST') {
      const body = await readJson(req, 64 * 1024);
      const { model, ses } = forgeModel(body);
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 3 * 60 * 1000);
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });
      try {
        const r = await findEquipment({ query: body.query, model, harnesses, workspace: (ses && ses.workspace) || settings.lastWorkspace || DEFAULT_WORKSPACE, signal: ac.signal, lang: reqLang(req) });
        if (r.error) throw new HttpError(r.error === 'err.forge.query' ? 400 : 502, r.error, r.error, r.vars);
        const lang = reqLang(req);
        return sendJson(res, 200, { ...r, proposals: r.proposals.map((x) => (x.error ? { ...x, error: msg(lang, x.error, x.vars || {}) } : x)) });
      } finally {
        clearTimeout(timer);
      }
    }
    if (p === '/api/equipments' && m === 'POST') {
      const body = await readJson(req, 4 * 1024 * 1024);
      const fx = forged(body.text);
      const ids = equipments.install(fx ? fx.text : body.text, { replace: body.replace === true, name: body.name });
      if (fx) writeForged(fx.spec);
      return sendJson(res, 201, { ids, equipments: equipments.list() });
    }
    const em = p.match(/^\/api\/equipments\/([a-z0-9][a-z0-9-]{0,31})(?:\/(env|default|check|export|cards\/[\w-]{1,60}\.png))?$/);
    if (!em) return sendJson(res, 404, { error: 'not found' });
    const [, id, sub] = em;
    if (!sub && m === 'DELETE') {
      equipments.remove(id);
      return sendJson(res, 200, { equipments: equipments.list() });
    }
    if (sub === 'env' && m === 'PUT') {
      equipments.setEnv(id, (await readJson(req, 64 * 1024)).values || {});
      return sendJson(res, 200, { equipment: equipments.summary(id) });
    }
    if (sub === 'default' && m === 'PUT') {
      equipments.setDefault(id, (await readJson(req, 4096)).on === true);
      return sendJson(res, 200, { equipment: equipments.summary(id) });
    }
    if (sub === 'check' && m === 'POST') {
      // start the server (if needed) and read its tools: the way to test an install and its variables
      try {
        await equipments.refreshTools(id, { workspace: settings.lastWorkspace });
      } catch (e) {
        if (e.status && e.status !== 502) throw e;
        const values = equipments.envOf(id);
        const equipment = equipments.summary(id);
        return sendJson(res, 502, { error: cleanEquipmentText(e.message || e, values).slice(0, 400),
          equipment: { ...equipment, error: cleanEquipmentText(equipment.error, values) } });
      }
      return sendJson(res, 200, { equipment: equipments.summary(id) });
    }
    if (sub === 'export' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': MIME['.json'], 'Content-Disposition': `attachment; filename="${id}.crunch-equipment.json"`, 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(shareForged(equipments.exportShare(id)), null, 2));
    }
    if (sub && sub.startsWith('cards/') && m === 'GET') {
      const file = equipments.artFile(id, sub.slice(6));
      if (!file) return sendJson(res, 404, { error: 'not found' });
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
      return fs.createReadStream(file).pipe(res);
    }
    return sendJson(res, 405, { error: 'method not allowed' });
  } catch (e) {
    throw e instanceof HttpError ? e : e && e.status ? new HttpError(e.status, e.message, e.key, e.vars) : e;
  }
}

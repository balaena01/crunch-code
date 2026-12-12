// The ARENA's BOSS encounter (Issue #8: moved from arena.js as they were): an approval waiting for the user staged as
// a boss (start, resolve, dismiss, close, the heartbeat, the scene), and the bosses themselves (REPO KRAKEN, RELIC
// WARDEN, dragon, golem, hydra). arena.js adds these methods to Arena with mixin(Arena, ArenaBoss): `this` is the Arena.
import { C, FONT_DISPLAY, FONT_MONO } from './theme.js';
import { ease, clamp, glyphText, drawGlow } from './arena-common.js';
import { drawIcon, isKrakenEquip, equipGlyph } from './icons.js';

export class ArenaBoss {
  // ── approval: boss encounter ────────────────────────────────────────
  // A mutating tool (write / edit / run) waits for the user's call. The boss is staged on the
  // canvas; the readable details and the buttons live in a DOM dialog over the arena.
  // There is deliberately no timer or charge meter: the boss waits as long as you need, and
  // allowing and denying get equally sized feedback, so nothing nudges you toward "yes".
  // auto: decided by the permission mode — the boss only flashes in before it is dealt with
  // equip: the equipment whose tool asks (its emblem becomes the RELIC WARDEN's face)
  encounterStart({ tool, name, color, risk, target, auto = false, worker = null, id = null, equip = null }) {
    // party mode: the boss shows up on the asking worker's lane (or as the MERGE TITAN); the field
    // keeps moving above the dialog instead of cutting to the boss scene
    if (this.pm && !this.pm.done) return this.pmEncounter({ tool, name, color, risk, target, auto, worker, id });
    this.enc = { tool, name, color, risk, target, equip, born: this.t, state: 'wait', resolvedAt: 0, decision: null, beatT: auto ? 9 : 0.2, auto };
    this.lockUntil = 0;
    this.setScene('boss');
    this.shake = Math.max(this.shake, auto ? 3 : risk === 'high' ? 12 : 7);
    this.flashAll = Math.max(this.flashAll, auto ? 0.12 : 0.3);
  }

  encounterResolve(decision, { auto = false, label = '' } = {}) {
    const E = this.enc;
    if (!E || E.state !== 'wait') return;
    if (auto && E.party) return; // party auto-decisions never open a boss; this one belongs to a real decision
    E.state = decision === 'deny' ? 'dodge' : 'parry';
    E.decision = decision;
    E.resolvedAt = this.t;
    if (E.party) {
      this.pmEncounterDone(E, decision, label);
      return;
    }
    const { x, y, R } = this.encounterPos();
    if (E.state === 'parry') {
      this.flashAll = Math.max(this.flashAll, 0.55);
      this.ring(x, y, R * 3, '#ffffff', 0.5, 8);
      this.ring(x, y, R * 2, C.lemon, 0.4, 5);
      this.spawn(x, y + R * 0.6, 60, { colors: [C.lemon, '#fff', E.color], speed: 420, g: 300, life: 0.9 });
      this.spawn(x, y, 24, { kind: 'debris', colors: [E.color, '#2a1a4d'], speed: 300, g: 900, life: 1.2, size: 3 });
      this.shake = Math.max(this.shake, 12);
      this.hitstopReq(0.09);
      this.pop(x, y + R + 18, label || (decision === 'always' ? 'TRUSTED PARRY!' : 'PARRY!'), C.lemon, auto ? 20 : 26);
    } else {
      this.shake = Math.max(this.shake, 6);
      this.pop(this.w * 0.25, y + R + 18, label || 'DODGE!', C.cyan, auto ? 20 : 26);
      this.spawn(this.w * 0.2, y + R, 30, { colors: [C.cyan, '#fff'], speed: 260, g: 0, life: 0.6, angle: Math.PI, spread: 0.8 });
    }
    this.lockUntil = this.t + (auto ? 0.45 : 0.9);
    // back to the fight when a Swarm or raid is still running (they hold the stage, so 'tool' would
    // leave the arena on an empty SKILL CAST or parked on the resolved boss). A result screen already waiting
    // stays next (an AUTO-PARRY resolves 0.3 s late; a fast turn may have ended meanwhile)
    if (this.queued !== 'clear') this.queued = this.holdScene() || 'tool';
  }

  // drop the encounter without a verdict (switched to another session)
  encounterDismiss() {
    const party = this.enc && this.enc.party;
    this.enc = null;
    if (party && this.pm && !this.pm.done) return; // the party field stays; only the boss leaves
    this.lockUntil = 0;
    this.queued = null;
    this.setScene('idle');
  }

  encounterClose() {
    if (!this.enc) return;
    if (this.enc.state === 'wait') this.enc.state = 'dodge';
    this.enc.resolvedAt = this.enc.resolvedAt || this.t;
    if (this.scene === 'boss') this.request(this.holdScene() || 'tool');
  }

  encounterPos() {
    const R = Math.max(22, Math.min(this.w * 0.09, this.h * 0.11));
    return { x: this.w / 2, y: 26 + R * 1.25, R };
  }

  updateEncounter(dt) {
    const E = this.enc;
    if (!E) return;
    if (E.state === 'wait' && (this.scene === 'boss' || (E.party && this.scene === 'party'))) {
      E.beatT -= dt;
      if (E.beatT <= 0) {
        E.beatT = E.risk === 'high' ? 0.5 : 0.75;
        this.sfx.encounterBeat(E.risk);
        E.beatAt = this.t;
      }
      if (!E.party && this.isDrawing() && !this.reduceMotion && this.density >= 1 && this.t >= (E.emberAt || 0)) {
        E.emberAt = this.t + (this.touchDraw ? 0.06 : 1 / 60);
        if (Math.random() < (E.risk === 'high' ? 0.6 : 0.3)) {
          const { x, y, R } = this.encounterPos();
          this.spawn(x + (Math.random() - 0.5) * R * 1.6, y + R * 0.5, 1, { colors: [E.color, C.orange], speed: 40, g: -120, life: 0.8, size: 2 });
        }
      }
    }
    if (E.state !== 'wait' && this.t - E.resolvedAt > 1.2 && (E.party || this.scene !== 'boss')) this.enc = null;
  }

  drawEncounter(g) {
    const E = this.enc;
    if (!E) return;
    const { w: W, h: H } = this;
    const { x, y, R } = this.encounterPos();
    const beat = E.beatAt && !this.reduceMotion && !this.lowFlash ? Math.max(0, 1 - (this.t - E.beatAt) / 0.35) : 0;
    // red vignette pulsing with the heartbeat
    const vg = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.2, W / 2, H / 2, Math.max(W, H) * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, `rgba(255,59,92,${0.18 + beat * 0.22})`);
    g.fillStyle = vg;
    g.fillRect(0, 0, W, H);

    let k = 1;
    let dx = 0;
    let dy = 0;
    const since = this.t - E.resolvedAt;
    if (E.state === 'parry') {
      k = 1 - ease(since / 0.6) * 0.45;
      dy = -ease(since / 0.4) * R * 0.5;
    } else if (E.state === 'dodge') {
      dx = Math.sin(clamp(since / 0.25, 0, 1) * Math.PI) * -R * 0.8;
    }
    const breathe = 1 + Math.sin(this.t * (E.risk === 'high' ? 6 : 3)) * 0.04 + beat * 0.06;
    g.save();
    g.translate(x + dx, y + dy);
    g.scale(k * breathe, k * breathe);
    // Soft radial aura behind the boss instead of shadowBlur=20..40 across 100+ sub-paths
    g.save();
    g.globalCompositeOperation = 'lighter';
    drawGlow(g, 0, 0, R * (1.55 + beat * 0.25), E.color, 0.34 + beat * 0.2);
    g.restore();
    if (E.tool === 'run_command') this.drawDragon(g, R, E.color);
    else if (E.tool === 'write_file') this.drawGolem(g, R, E.color);
    else if (/^(use_equipment|mcp):/.test(String(E.tool || ''))) {
      if (isKrakenEquip(E.equip)) this.drawKraken(g, R, E.color, E.risk);
      else this.drawWarden(g, R, E.color, E.equip);
    }
    else this.drawHydra(g, R, E.color);
    g.restore();

    // dodge: the claw swipes that miss
    if (E.state === 'dodge' && since < 0.5) {
      g.save();
      g.strokeStyle = C.red;
      g.lineCap = 'round';
      for (let i = 0; i < 3; i++) {
        const kk = clamp((since - i * 0.04) / 0.22, 0, 1);
        if (kk <= 0) continue;
        g.globalAlpha = 1 - kk;
        g.lineWidth = 6;
        g.beginPath();
        g.moveTo(W * 0.15 + i * 18, y - R + i * 14);
        g.quadraticCurveTo(W * 0.5, y + R * 1.6, W * (0.15 + 0.7 * kk) + i * 18, y + R * 0.4 + i * 14);
        g.stroke();
      }
      g.restore();
    }

    g.textAlign = 'left';
    g.font = `13px ${FONT_DISPLAY}`;
    g.fillStyle = C.red;
    glyphText(g, '⚠ BOSS ENCOUNTER', 12, 22);
    g.textAlign = 'right';
    g.font = `11px ${FONT_DISPLAY}`;
    g.fillStyle = E.color;
    g.fillText(E.name, W - 12, 22);
    if (E.state === 'wait') {
      g.textAlign = 'center';
      g.font = `9px ${FONT_MONO}`;
      g.globalAlpha = 0.5 + 0.4 * Math.sin(this.t * 3);
      g.fillStyle = C.ink;
      g.fillText('THE BOSS WAITS FOR YOUR CALL — no time limit', W / 2, y + R * 1.55 + 10);
      g.globalAlpha = 1;
    }
  }

  // REPO KRAKEN (a GitHub equipment's tool asks): a round head with two eyes in the equipment's colour and eight
  // tentacles that sway; their tips hold the marks of a repository in turn: a commit (a ringed dot), a branch
  // (a fork of three dots), a pull request (an arrow into a dot). Over the head, a small commit graph glows.
  // An original creature: it is drawn from shapes here, not from GitHub's logo.
  drawKraken(g, R, color, risk) {
    const t = this.t;
    const fast = risk === 'high' ? 1.8 : 1;
    const bob = Math.sin(t * 1.8) * R * 0.06;
    g.save();
    g.translate(0, bob);
    // tentacles behind the head: out to the left and right from the head's lower edge, curling up at the tips
    // (the BOSS window covers the lower half of the arena, so they spread sideways, not down)
    const N = 8;
    for (let k = 0; k < N; k++) {
      const u = k / (N - 1); // 0 … 1, left to right
      const side = u < 0.5 ? -1 : 1;
      const out = Math.abs(u - 0.5) * 2; // 0 in the middle, 1 at the outer ones
      const bx = (u - 0.5) * R * 1.2;
      const by = R * 0.12;
      const len = R * (0.7 + 1.0 * out);
      const SEG = 12;
      const pts = [[bx, by]];
      let dir = Math.PI / 2 - side * out * 1.45; // down in the middle, sideways at the outside
      for (let i = 1; i <= SEG; i++) {
        const f = i / SEG;
        dir -= side * (0.09 + 0.05 * out) + Math.sin(t * 2.4 * fast + k * 0.9 + f * 3) * 0.06; // curl up, and sway
        const [px, py] = pts[i - 1];
        pts.push([px + Math.cos(dir) * (len / SEG), py + Math.sin(dir) * (len / SEG)]);
      }
      g.strokeStyle = color;
      g.lineCap = 'round';
      for (let i = 0; i < SEG; i++) {
        g.lineWidth = Math.max(2, R * 0.22 * (1 - i / SEG));
        g.beginPath();
        g.moveTo(pts[i][0], pts[i][1]);
        g.lineTo(pts[i + 1][0], pts[i + 1][1]);
        g.stroke();
      }
      // suckers: small dark dots along the first half
      g.fillStyle = '#120a26';
      for (let i = 2; i < SEG / 2; i += 2) g.fillRect(pts[i][0] - 1.5, pts[i][1] - 1.5, 3, 3);
      // the tip holds a repository mark
      const [tx, ty] = pts[SEG];
      const m = (k + Math.floor(t * 0.5)) % 3;
      g.save();
      g.translate(tx, ty);
      g.shadowBlur = 0;
      g.strokeStyle = C.lemon;
      g.fillStyle = C.lemon;
      g.lineWidth = 2;
      const s = Math.max(3, R * 0.09);
      if (m === 0) {
        // a commit: a dot in a ring
        g.beginPath();
        g.arc(0, 0, s * 1.4, 0, Math.PI * 2);
        g.stroke();
        g.fillRect(-s / 2, -s / 2, s, s);
      } else if (m === 1) {
        // a branch: one dot below that forks into two above
        g.beginPath();
        g.moveTo(0, s * 1.6);
        g.lineTo(0, -s * 1.4);
        g.moveTo(0, s * 0.2);
        g.lineTo(s * 1.4, -s * 1.4);
        g.stroke();
        for (const [qx, qy] of [[0, s * 1.6], [0, -s * 1.4], [s * 1.4, -s * 1.4]]) g.fillRect(qx - s / 2, qy - s / 2, s, s);
      } else {
        // a pull request: an arrow from one dot into another
        g.fillRect(-s * 1.6 - s / 2, -s / 2, s, s);
        g.fillRect(s * 1.6 - s / 2, -s / 2, s, s);
        g.beginPath();
        g.moveTo(-s, 0);
        g.lineTo(s * 0.9, 0);
        g.moveTo(s * 0.3, -s * 0.6);
        g.lineTo(s * 0.9, 0);
        g.lineTo(s * 0.3, s * 0.6);
        g.stroke();
      }
      g.restore();
    }
    // the head: a dome in the equipment's colour, a darker band, pixel spots
    g.fillStyle = color;
    g.beginPath();
    g.ellipse(0, -R * 0.25, R * 0.78, R * 0.66, 0, 0, Math.PI * 2);
    g.fill();
    g.shadowBlur = 0;
    g.fillStyle = 'rgba(18,10,38,0.35)';
    g.beginPath();
    g.ellipse(0, R * 0.12, R * 0.72, R * 0.2, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = 'rgba(18,10,38,0.45)';
    for (const [sx, sy] of [[-0.42, -0.62], [0.36, -0.7], [-0.15, -0.82], [0.5, -0.38], [-0.55, -0.3]]) g.fillRect(sx * R - 2, sy * R - 2, 4, 4);
    // eyes: dark sockets, lemon pupils that look side to side, a blink now and then
    const open = Math.abs(Math.sin(t * 0.8)) > 0.07 ? 1 : 0.12;
    const look = Math.sin(t * 0.7) * R * 0.06;
    for (const sx of [-1, 1]) {
      g.fillStyle = '#120a26';
      g.beginPath();
      g.ellipse(sx * R * 0.3, -R * 0.22, R * 0.17, R * 0.19 * open, 0, 0, Math.PI * 2);
      g.fill();
      if (open > 0.5) {
        g.fillStyle = C.lemon;
        g.fillRect(sx * R * 0.3 + look - R * 0.06, -R * 0.27, R * 0.12, R * 0.12);
      }
    }
    // the commit graph over the head: three nodes on a line, the newest one pulsing
    const gy = -R * 1.12;
    g.strokeStyle = C.lemon;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(-R * 0.45, gy);
    g.lineTo(R * 0.45, gy);
    g.stroke();
    for (let i = 0; i < 3; i++) {
      const nx = (i - 1) * R * 0.45;
      const pulse = i === 2 ? 1 + 0.35 * Math.sin(t * 5) : 1;
      const ns = R * 0.08 * pulse;
      g.fillStyle = i === 2 ? C.lemon : color;
      g.fillRect(nx - ns, gy - ns, ns * 2, ns * 2);
    }
    g.restore();
  }

  // RELIC WARDEN (an equipment's tool asks): a floating stone tablet in the equipment's colour with the
  // equipment's own emblem as its face (GitHub: the octopus), runes circling it, eyes that blink
  drawWarden(g, R, color, equip) {
    const t = this.t;
    const bob = Math.sin(t * 2.2) * R * 0.06;
    g.save();
    g.translate(0, bob);
    // the tablet: an octagon, a dark core, a bright rim
    const oct = (r) => {
      g.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = Math.PI / 8 + (i * Math.PI) / 4;
        g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      g.closePath();
    };
    g.fillStyle = color;
    oct(R * 1.05);
    g.fill();
    g.shadowBlur = 0;
    g.fillStyle = '#120a26';
    oct(R * 0.88);
    g.fill();
    g.strokeStyle = color;
    g.lineWidth = 2;
    oct(R * 0.74);
    g.stroke();
    // the face: the equipment's emblem, big, pixel for pixel
    const size = Math.round(R * 1.1);
    g.fillStyle = color;
    if (!drawIcon(g, equipGlyph(equip && equip.icon), -size / 2, -size / 2, size)) drawIcon(g, '🎒', -size / 2, -size / 2, size);
    // eyes over the face: a slow blink
    const open = Math.abs(Math.sin(t * 0.9)) > 0.08 ? 1 : 0.15;
    g.fillStyle = C.lemon;
    for (const s of [-1, 1]) g.fillRect(s * R * 0.36 - R * 0.07, -R * 0.62, R * 0.14, R * 0.1 * open);
    g.restore();
    // runes circling the tablet
    for (let i = 0; i < 6; i++) {
      const a = t * 1.3 + (i * Math.PI) / 3;
      const rx = Math.cos(a) * R * 1.45;
      const ry = Math.sin(a) * R * 0.55 + bob;
      g.globalAlpha = 0.55 + 0.45 * Math.sin(a * 2);
      g.fillStyle = i % 2 ? color : C.lemon;
      g.fillRect(rx - 3, ry - 3, 6, 6);
      g.fillRect(rx - 1, ry - 7, 2, 14);
    }
    g.globalAlpha = 1;
  }

  drawDragon(g, R, color) {
    // horned head with glowing eyes and flickering breath
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(-R, -R * 0.3);
    g.lineTo(-R * 1.25, -R * 1.1);
    g.lineTo(-R * 0.55, -R * 0.65);
    g.lineTo(0, -R * 0.9);
    g.lineTo(R * 0.55, -R * 0.65);
    g.lineTo(R * 1.25, -R * 1.1);
    g.lineTo(R, -R * 0.3);
    g.lineTo(R * 0.7, R * 0.6);
    g.lineTo(0, R);
    g.lineTo(-R * 0.7, R * 0.6);
    g.closePath();
    g.fill();
    g.shadowBlur = 0;
    g.fillStyle = C.lemon;
    for (const s of [-1, 1]) {
      g.beginPath();
      g.moveTo(s * R * 0.15, -R * 0.2);
      g.lineTo(s * R * 0.6, -R * 0.35);
      g.lineTo(s * R * 0.5, -R * 0.05);
      g.closePath();
      g.fill();
    }
    g.fillStyle = '#1a0f35';
    g.fillRect(-R * 0.35, R * 0.45, R * 0.7, R * 0.12);
    const f = 0.6 + Math.random() * 0.4;
    g.fillStyle = `rgba(255,138,61,${0.6 * f})`;
    g.beginPath();
    g.arc(0, R * 0.95, R * 0.25 * f, 0, Math.PI * 2);
    g.fill();
  }

  drawGolem(g, R, color) {
    // a body of stacked file pages
    for (let i = 0; i < 4; i++) {
      g.fillStyle = i % 2 ? color : '#c86a2a';
      g.fillRect(-R * (0.9 - i * 0.08), -R + i * R * 0.5, R * (1.8 - i * 0.16), R * 0.46);
    }
    g.shadowBlur = 0;
    g.fillStyle = '#ffe9a8';
    g.fillRect(-R * 0.45, -R * 0.75, R * 0.25, R * 0.16);
    g.fillRect(R * 0.2, -R * 0.75, R * 0.25, R * 0.16);
    g.fillStyle = 'rgba(11,7,23,0.5)';
    for (let i = 0; i < 4; i++) g.fillRect(-R * 0.6, -R * 0.4 + i * R * 0.38, R * 1.2, 2);
  }

  drawHydra(g, R, color) {
    // three swaying necks with heads
    for (let i = -1; i <= 1; i++) {
      const sway = Math.sin(this.t * 3 + i * 1.3) * R * 0.2;
      g.strokeStyle = color;
      g.lineWidth = R * 0.28;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(i * R * 0.35, R);
      g.quadraticCurveTo(i * R * 0.9 + sway, R * 0.1, i * R * 0.75 + sway, -R * 0.55);
      g.stroke();
      g.fillStyle = color;
      g.beginPath();
      g.ellipse(i * R * 0.75 + sway, -R * 0.65, R * 0.3, R * 0.22, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = C.lemon;
      g.beginPath();
      g.arc(i * R * 0.75 + sway + R * 0.1, -R * 0.7, R * 0.06, 0, Math.PI * 2);
      g.fill();
    }
  }
}

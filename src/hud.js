// 2D overlay: reticle, radar, vitals, ammo, kill feed, scope.

export class HUD {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.hitmarker = 0;
    this.hitmarkerKill = false;
    this.feed = [];
    this.popups = [];
    this.banner = null;
    this.sweep = 0;
    this.resize();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(this.canvas.clientWidth * dpr);
    this.canvas.height = Math.floor(this.canvas.clientHeight * dpr);
    this.dpr = dpr;
  }

  // Wipes the overlay. Without this the kill feed and the last banner of a
  // finished run are still sitting on the canvas behind the main menu.
  reset() {
    this.feed.length = 0;
    this.popups.length = 0;
    this.banner = null;
    this.hitmarker = 0;
    this.clear();
  }

  clear() {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  hit(kill) { this.hitmarker = kill ? 0.5 : 0.32; this.hitmarkerKill = kill; }
  kill(text, sub) { this.feed.unshift({ text, sub, life: 4.5 }); if (this.feed.length > 5) this.feed.pop(); }
  popup(text, color = '#7dd6ff') { this.popups.push({ text, color, life: 1.2 }); }
  showBanner(title, sub, life = 2.6) { this.banner = { title, sub, life, max: life }; }

  update(dt) {
    this.hitmarker = Math.max(0, this.hitmarker - dt * 1.6);
    this.sweep += dt * 1.6;
    for (let i = this.feed.length - 1; i >= 0; i--) {
      this.feed[i].life -= dt;
      if (this.feed[i].life <= 0) this.feed.splice(i, 1);
    }
    for (let i = this.popups.length - 1; i >= 0; i--) {
      this.popups[i].life -= dt;
      if (this.popups[i].life <= 0) this.popups.splice(i, 1);
    }
    if (this.banner) {
      this.banner.life -= dt;
      if (this.banner.life <= 0) this.banner = null;
    }
  }

  draw(game) {
    const ctx = this.ctx;
    const W = this.canvas.width, H = this.canvas.height;
    const s = this.dpr;
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.scale(s, s);
    const w = W / s, h = H / s;
    const cx = w / 2, cy = h / 2;
    const p = game.player;

    // Every weapon has an optic now, so the sight picture is chosen by the
    // optic rather than special-cased on the sniper.
    const optic = p.def.optic;
    if (p.ads > 0.02 && optic.shroud > 0) this.drawScope(ctx, w, h, p, optic);
    if (p.ads > 0.35 && optic.shroud <= 0) this.drawOptic(ctx, cx, cy, p, optic);
    if (p.ads < 0.85) this.drawReticle(ctx, cx, cy, game);

    this.drawHitmarker(ctx, cx, cy);
    this.drawDamage(ctx, cx, cy, p);
    this.drawRadar(ctx, w, h, game);
    this.drawVitals(ctx, w, h, game);
    this.drawAmmo(ctx, w, h, game);
    this.drawTop(ctx, w, h, game);
    this.drawFeed(ctx, w, h);
    this.drawPopups(ctx, w, h);
    this.drawBanner(ctx, w, h);

    ctx.restore();
  }

  drawReticle(ctx, cx, cy, game) {
    const p = game.player;
    const def = p.def;
    let spread = p.ads > 0.5 ? def.spreadAds : def.spread;
    if (Math.hypot(p.vel[0], p.vel[2]) > 1.2) spread = Math.max(spread, def.spreadMove * (1 - p.ads * 0.6));
    spread += p.bloom;
    const gap = 5 + spread * 620 + p.kick * 8;
    const len = 7;
    const a = 0.85 * Math.max(0, 1 - p.ads / 0.85);
    if (a <= 0.01) return;
    ctx.strokeStyle = `rgba(200,255,235,${a})`;
    ctx.lineWidth = 1.6;
    ctx.lineCap = 'round';
    ctx.shadowColor = 'rgba(0,255,190,0.55)';
    ctx.shadowBlur = 5;
    ctx.beginPath();
    for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
      ctx.moveTo(cx + dx * gap, cy + dy * gap);
      ctx.lineTo(cx + dx * (gap + len), cy + dy * (gap + len));
    }
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = `rgba(215,255,240,${a * 0.9})`;
    ctx.fillRect(cx - 1, cy - 1, 2, 2);
  }

  // Non-magnified sights: reflex dot, holographic circle-dot, ghost ring. These
  // deliberately keep peripheral vision — only the magnified optic blacks out.
  drawOptic(ctx, cx, cy, p, optic) {
    const k = Math.min(1, (p.ads - 0.35) / 0.5);
    if (k <= 0) return;
    const [cr, cg, cb] = optic.color;
    const col = (a) => `rgba(${cr},${cg},${cb},${(a * k).toFixed(3)})`;
    // the reticle floats with whatever sway the weapon has not yet settled out
    const ox = -p.swayX * 2.2 * (1 - k) * 8;
    const oy = -p.swayY * 1.8 * (1 - k) * 8;
    const x = cx + ox, y = cy + oy;

    ctx.save();
    ctx.lineCap = 'round';

    // the glass, and the housing ring just outside it
    const lens = optic.reticle === 'ring' ? 104 : 82;
    const grad = ctx.createRadialGradient(cx, cy, lens * 0.60, cx, cy, lens * 1.65);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, `rgba(3,6,8,${(0.40 * k).toFixed(3)})`);
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(cx, cy, lens * 1.65, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = `rgba(8,11,13,${(0.62 * k).toFixed(3)})`;
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(cx, cy, lens, 0, Math.PI * 2); ctx.stroke();
    // faint coated-glass tint across the window
    ctx.strokeStyle = `rgba(90,190,210,${(0.14 * k).toFixed(3)})`;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, lens - 3, 0, Math.PI * 2); ctx.stroke();

    ctx.shadowColor = col(0.85);
    ctx.shadowBlur = 14;

    if (optic.reticle === 'circledot') {
      ctx.strokeStyle = col(0.95);
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, 27, 0, Math.PI * 2); ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
        ctx.moveTo(x + dx * 27, y + dy * 27);
        ctx.lineTo(x + dx * 35, y + dy * 35);
      }
      ctx.stroke();
      ctx.fillStyle = col(1);
      ctx.beginPath(); ctx.arc(x, y, 2.1, 0, Math.PI * 2); ctx.fill();
    } else if (optic.reticle === 'ring') {
      // aperture ring with the pellet spread shown as an inner dashed circle
      ctx.strokeStyle = col(0.55);
      ctx.lineWidth = 2.4;
      ctx.beginPath(); ctx.arc(x, y, 46, 0, Math.PI * 2); ctx.stroke();
      const spreadR = 20 + p.def.spreadAds * 620;
      ctx.setLineDash([4, 7]);
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = col(0.42);
      ctx.beginPath(); ctx.arc(x, y, spreadR, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = col(1);
      ctx.beginPath(); ctx.arc(x, y, 3.0, 0, Math.PI * 2); ctx.fill();
    } else {
      // plain reflex dot with a soft bloom halo
      const halo = ctx.createRadialGradient(x, y, 0, x, y, 13);
      halo.addColorStop(0, col(0.55));
      halo.addColorStop(1, col(0));
      ctx.fillStyle = halo;
      ctx.beginPath(); ctx.arc(x, y, 13, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = col(1);
      ctx.beginPath(); ctx.arc(x, y, 2.6, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  // Magnified telescopic sight: black shroud, mil-dot ladder, moving eye box.
  drawScope(ctx, w, h, p, optic) {
    const k = Math.min(1, p.ads / 0.85);
    const cx = w / 2, cy = h / 2;
    const r = Math.min(w, h) * (0.30 + 0.12 * k);
    const [cr, cg, cb] = optic.color;
    const col = (a) => `rgba(${cr},${cg},${cb},${(a * k).toFixed(3)})`;

    ctx.save();
    ctx.globalAlpha = k;
    ctx.fillStyle = 'rgba(0,0,0,0.985)';
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.arc(cx, cy, r, 0, Math.PI * 2, true);
    ctx.fill('evenodd');

    // eye-box shadow: rolls around the edge as the rifle sways
    const ex = cx - p.swayX * 9, ey = cy - p.swayY * 7;
    const grad = ctx.createRadialGradient(ex, ey, r * 0.50, cx, cy, r);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(0,0,0,0.94)');
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;

    // lens coating flare across the top-left of the glass
    const flare = ctx.createLinearGradient(cx - r, cy - r, cx + r * 0.3, cy + r * 0.3);
    flare.addColorStop(0, `rgba(150,210,255,${(0.10 * k).toFixed(3)})`);
    flare.addColorStop(0.5, 'rgba(150,210,255,0)');
    ctx.fillStyle = flare;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();

    ctx.strokeStyle = col(0.78);
    ctx.lineWidth = 1.3;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(cx - r, cy); ctx.lineTo(cx - 16, cy);
    ctx.moveTo(cx + 16, cy); ctx.lineTo(cx + r, cy);
    ctx.moveTo(cx, cy - r); ctx.lineTo(cx, cy - 16);
    ctx.moveTo(cx, cy + 16); ctx.lineTo(cx, cy + r);
    ctx.stroke();

    // mil-dot drop ladder below centre, windage ticks either side
    ctx.lineWidth = 1;
    ctx.strokeStyle = col(0.62);
    ctx.beginPath();
    for (let i = 1; i <= 6; i++) {
      const y = cy + i * r * 0.115;
      const t = i % 2 === 0 ? 13 : 7;
      ctx.moveTo(cx - t, y); ctx.lineTo(cx + t, y);
    }
    for (let i = 1; i <= 5; i++) {
      const x = i * r * 0.145;
      const t = i % 2 === 0 ? 8 : 5;
      ctx.moveTo(cx - x, cy - t); ctx.lineTo(cx - x, cy + t);
      ctx.moveTo(cx + x, cy - t); ctx.lineTo(cx + x, cy + t);
    }
    ctx.stroke();

    ctx.fillStyle = col(0.55);
    for (let i = 1; i <= 3; i++) {
      const y = cy + i * r * 0.23;
      ctx.beginPath(); ctx.arc(cx, y, 1.6, 0, Math.PI * 2); ctx.fill();
    }

    ctx.fillStyle = col(0.95);
    ctx.beginPath(); ctx.arc(cx, cy, 1.7, 0, Math.PI * 2); ctx.fill();

    // scope bezel + magnification readout
    ctx.strokeStyle = `rgba(0,0,0,${(0.9 * k).toFixed(3)})`;
    ctx.lineWidth = 6;
    ctx.beginPath(); ctx.arc(cx, cy, r + 3, 0, Math.PI * 2); ctx.stroke();
    ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = col(0.6);
    ctx.fillText(optic.mag, cx, cy + r - 14);
    ctx.restore();
  }

  drawHitmarker(ctx, cx, cy) {
    if (this.hitmarker <= 0) return;
    const k = this.hitmarker / 0.32;
    const g = 6 + (1 - Math.min(k, 1)) * 4;
    ctx.save();
    ctx.globalAlpha = Math.min(1, k);
    ctx.strokeStyle = this.hitmarkerKill ? '#ff4d3d' : '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      ctx.moveTo(cx + sx * g, cy + sy * g);
      ctx.lineTo(cx + sx * (g + 6), cy + sy * (g + 6));
    }
    ctx.stroke();
    ctx.restore();
  }

  drawDamage(ctx, cx, cy, p) {
    for (const d of p.damageDirs) {
      const rel = d.ang - p.yaw;
      const a = Math.min(1, d.life / 1.4);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rel);
      ctx.globalAlpha = a * 0.85;
      const R = 120;
      const grad = ctx.createLinearGradient(0, -R - 30, 0, -R + 30);
      grad.addColorStop(0, 'rgba(255,40,30,0)');
      grad.addColorStop(0.5, 'rgba(255,60,40,0.95)');
      grad.addColorStop(1, 'rgba(255,40,30,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(-42, -R + 26);
      ctx.lineTo(0, -R - 16);
      ctx.lineTo(42, -R + 26);
      ctx.lineTo(0, -R + 6);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  drawRadar(ctx, w, h, game) {
    const R = 78, cx = 22 + R, cy = 22 + R;
    const p = game.player;
    ctx.save();
    ctx.globalAlpha = 0.92;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(4,12,12,0.55)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(120,255,205,0.35)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy, R * 0.62, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(120,255,205,0.16)'; ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy, R * 0.3, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy);
    ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R);
    ctx.stroke();

    // sweep
    const sa = this.sweep % (Math.PI * 2);
    ctx.save();
    ctx.translate(cx, cy); ctx.rotate(sa);
    const sg = ctx.createLinearGradient(0, 0, R, 0);
    sg.addColorStop(0, 'rgba(120,255,205,0.20)');
    sg.addColorStop(1, 'rgba(120,255,205,0)');
    ctx.fillStyle = sg;
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, R, -0.5, 0); ctx.closePath(); ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, R - 2, 0, Math.PI * 2); ctx.clip();
    // The map is far bigger than the original compound, so the radar covers a
    // proportionally larger slice of it rather than a tiny bubble.
    const RANGE = 62;
    const scale = R / RANGE;
    const sy = Math.sin(p.yaw), cyw = Math.cos(p.yaw);
    for (const e of game.enemies) {
      if (e.dead) continue;
      const dx = e.pos[0] - p.pos[0], dz = e.pos[2] - p.pos[2];
      // project onto the player's right/forward axes; forward points up
      const rx = -dx * cyw + dz * sy;
      const rz = dx * sy + dz * cyw;
      const px = cx + rx * scale, py = cy - rz * scale;
      if (Math.hypot(dx, dz) > RANGE) continue;
      const pulse = 0.55 + 0.45 * Math.sin(this.sweep * 3 + e.pos[0]);
      ctx.fillStyle = e.elite ? `rgba(90,220,255,${pulse})` : `rgba(255,72,52,${pulse})`;
      ctx.beginPath(); ctx.arc(px, py, e.elite ? 4 : 3, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();

    // player arrow
    ctx.fillStyle = 'rgba(190,255,235,0.95)';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 7); ctx.lineTo(cx + 5, cy + 6); ctx.lineTo(cx, cy + 3); ctx.lineTo(cx - 5, cy + 6);
    ctx.closePath(); ctx.fill();
    ctx.font = '600 10px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(120,255,205,0.55)';
    ctx.textAlign = 'center';
    ctx.fillText('N', cx, cy - R + 12);
    ctx.restore();
  }

  drawVitals(ctx, w, h, game) {
    const p = game.player;
    const x = 30, y = h - 46;
    const bw = 240, bh = 9;
    const frac = Math.max(0, p.hp / p.maxHp);
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.42)';
    ctx.fillRect(x - 2, y - 2, bw + 4, bh + 4);
    const grad = ctx.createLinearGradient(x, 0, x + bw, 0);
    if (frac > 0.5) { grad.addColorStop(0, '#39ffc0'); grad.addColorStop(1, '#12d6a0'); }
    else if (frac > 0.25) { grad.addColorStop(0, '#ffcf4d'); grad.addColorStop(1, '#ff9a2e'); }
    else { grad.addColorStop(0, '#ff5a44'); grad.addColorStop(1, '#c81f16'); }
    ctx.fillStyle = grad;
    ctx.shadowColor = frac > 0.5 ? 'rgba(60,255,200,0.6)' : 'rgba(255,80,60,0.7)';
    ctx.shadowBlur = 10;
    ctx.fillRect(x, y, bw * frac, bh);
    ctx.shadowBlur = 0;
    // segment ticks
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    for (let i = 1; i < 10; i++) ctx.fillRect(x + (bw / 10) * i, y, 1.5, bh);
    ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(190,230,220,0.75)';
    ctx.textAlign = 'left';
    ctx.fillText(`VITALS  ${Math.ceil(p.hp)}`, x, y - 8);
    ctx.fillText(`FRAG ${p.grenades}`, x + 150, y - 8);
    ctx.restore();
  }

  drawAmmo(ctx, w, h, game) {
    const p = game.player;
    const w0 = p.weapon;
    const x = w - 30, y = h - 40;
    ctx.save();
    ctx.textAlign = 'right';
    ctx.fillStyle = w0.ammo === 0 ? '#ff5544' : '#eafff8';
    ctx.font = '700 42px "Segoe UI", system-ui, sans-serif';
    ctx.shadowColor = 'rgba(0,0,0,0.8)'; ctx.shadowBlur = 8;
    ctx.fillText(`${w0.ammo}`, x - 62, y);
    ctx.font = '600 20px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(190,225,215,0.65)';
    ctx.fillText(`/ ${w0.reserve}`, x, y);
    ctx.font = '600 12px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(120,255,205,0.8)';
    ctx.fillText(p.def.name, x, y - 46);
    ctx.font = '600 10px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(170,205,200,0.5)';
    ctx.fillText(`${p.def.optic.name}  ·  ${p.def.optic.mag}`, x, y - 32);
    if (p.reloading > 0) {
      const k = 1 - p.reloading / p.def.reload;
      ctx.fillStyle = 'rgba(255,190,60,0.9)';
      ctx.fillRect(x - 150, y + 10, 150 * k, 3);
      ctx.fillStyle = 'rgba(255,190,60,0.25)';
      ctx.fillRect(x - 150, y + 10, 150, 3);
      ctx.textAlign = 'right';
      ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
      ctx.fillText('RELOADING', x, y + 26);
    } else if (w0.ammo === 0) {
      ctx.fillStyle = 'rgba(255,80,60,0.9)';
      ctx.font = '600 12px "Segoe UI", system-ui, sans-serif';
      ctx.fillText('PRESS R', x, y + 24);
    }
    // weapon slots
    ctx.textAlign = 'right';
    ctx.font = '600 10px "Segoe UI", system-ui, sans-serif';
    let sy = y - 70;
    for (let i = p.weapons.length - 1; i >= 0; i--) {
      const sel = i === p.current;
      ctx.fillStyle = sel ? 'rgba(120,255,205,0.95)' : 'rgba(160,190,185,0.35)';
      ctx.fillText(`${i + 1}  ${p.weapons[i].def.name}`, x, sy);
      sy -= 15;
    }
    ctx.restore();
  }

  drawTop(ctx, w, h, game) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.font = '700 13px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(120,255,205,0.9)';
    ctx.fillText(`WAVE ${game.wave}`, w / 2, 30);
    ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(200,225,220,0.55)';
    const remaining = game.enemies.filter((e) => !e.dead).length + game.pendingSpawns;
    ctx.fillText(game.intermission > 0
      ? `NEXT WAVE IN ${Math.ceil(game.intermission)}`
      : `HOSTILES REMAINING ${remaining}`, w / 2, 48);
    ctx.font = '700 10px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = game.difficulty.color;
    ctx.fillText(game.difficulty.label.toUpperCase(), w / 2, 65);

    ctx.textAlign = 'right';
    ctx.font = '700 20px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(235,255,250,0.92)';
    ctx.fillText(game.score.toLocaleString(), w - 30, 36);
    ctx.font = '600 10px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(200,225,220,0.45)';
    ctx.fillText('SCORE', w - 30, 50);
    if (game.combo > 1) {
      ctx.fillStyle = 'rgba(255,190,60,0.95)';
      ctx.font = '700 13px "Segoe UI", system-ui, sans-serif';
      ctx.fillText(`x${game.combo} STREAK`, w - 30, 68);
    }
    ctx.restore();
  }

  drawFeed(ctx, w, h) {
    ctx.save();
    ctx.textAlign = 'right';
    let y = 96;
    for (const f of this.feed) {
      const a = Math.min(1, f.life / 1.2);
      ctx.globalAlpha = a;
      ctx.font = '600 12px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = '#ff6a52';
      ctx.fillText(f.text, w - 30, y);
      if (f.sub) {
        ctx.fillStyle = 'rgba(200,225,220,0.5)';
        ctx.font = '600 10px "Segoe UI", system-ui, sans-serif';
        ctx.fillText(f.sub, w - 30, y + 13);
      }
      y += 30;
    }
    ctx.restore();
  }

  drawPopups(ctx, w, h) {
    ctx.save();
    ctx.textAlign = 'center';
    let i = 0;
    for (const p of this.popups) {
      const a = Math.min(1, p.life / 0.5);
      ctx.globalAlpha = a;
      ctx.font = '700 15px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = p.color;
      ctx.fillText(p.text, w / 2 + 90, h / 2 - 20 - (1.2 - p.life) * 40 - i * 18);
      i++;
    }
    ctx.restore();
  }

  drawBanner(ctx, w, h) {
    if (!this.banner) return;
    const b = this.banner;
    const k = b.life / b.max;
    const a = Math.min(1, k * 3) * Math.min(1, (1 - k) * 6 + 0.2);
    ctx.save();
    ctx.globalAlpha = Math.min(1, a);
    ctx.textAlign = 'center';
    ctx.font = '700 40px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(235,255,250,0.95)';
    ctx.shadowColor = 'rgba(0,255,190,0.5)';
    ctx.shadowBlur = 22;
    ctx.fillText(b.title, w / 2, h * 0.32);
    ctx.shadowBlur = 0;
    ctx.font = '600 13px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(120,255,205,0.8)';
    ctx.fillText(b.sub, w / 2, h * 0.32 + 26);
    ctx.restore();
  }
}

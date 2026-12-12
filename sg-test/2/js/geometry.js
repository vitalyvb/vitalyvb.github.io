/* geometry.js: builds the gate mesh, the star field and the grids the shaders deform. */
(function () {
  'use strict';
  const SG = (window.SG = window.SG || {});
  const { TAU, rng } = SG.util;

  const GLYPHS = 39;
  const CHEVRONS = 9;
  const HORIZON_RADIUS = 0.725;

  /* Part ids, read by the gate shader. */
  const PART = { RING: 0, GLYPHS: 1, CHEVRON: 2, LIGHT: 3 };

  /* Vertex layout: position(3) normal(3) uv(2) part(1) chevron(1). */
  class MeshBuilder {
    constructor() {
      this.vertices = [];
      this.indices = [];
      this.count = 0;
    }
    vert(px, py, pz, nx, ny, nz, u, v, part, chevron) {
      this.vertices.push(px, py, pz, nx, ny, nz, u, v, part, chevron);
      return this.count++;
    }
    tri(a, b, c) {
      this.indices.push(a, b, c);
    }
    quad(a, b, c, d) {
      this.indices.push(a, b, c, a, c, d);
    }
  }

  /* Revolves a closed, clockwise (r, z) profile around the z axis. Every profile edge gets
     its own flat normal, which gives the ring hard bevels. */
  function lathe(mb, profile, segments, part, uvFor) {
    for (let e = 0; e < profile.length; e++) {
      const [r0, z0] = profile[e];
      const [r1, z1] = profile[(e + 1) % profile.length];
      let nr = -(z1 - z0), nz = r1 - r0;
      const l = Math.hypot(nr, nz);
      nr /= l; nz /= l;
      let prevA = 0, prevB = 0;
      for (let s = 0; s <= segments; s++) {
        const f = s / segments;
        const c = Math.cos(f * TAU), sn = Math.sin(f * TAU);
        const uv0 = uvFor ? uvFor(e, 0, f) : null;
        const uv1 = uvFor ? uvFor(e, 1, f) : null;
        const a = mb.vert(r0 * c, r0 * sn, z0, nr * c, nr * sn, nz, uv0 ? uv0[0] : -1, uv0 ? uv0[1] : -1, part, 0);
        const b = mb.vert(r1 * c, r1 * sn, z1, nr * c, nr * sn, nz, uv1 ? uv1[0] : -1, uv1 ? uv1[1] : -1, part, 0);
        if (s > 0) mb.quad(prevA, a, b, prevB);
        prevA = a; prevB = b;
      }
    }
  }

  /* Extrudes a convex polygon between z0 and z1. The polygon is given in a chevron's own
     frame (x across, y pointing away from the gate centre) and placed at angle phi. */
  function prism(mb, polygon, z0, z1, phi, part, chevron) {
    let area = 0;
    for (let k = 0; k < polygon.length; k++) {
      const [x0, y0] = polygon[k], [x1, y1] = polygon[(k + 1) % polygon.length];
      area += x0 * y1 - x1 * y0;
    }
    const poly = area < 0 ? polygon.slice().reverse() : polygon;
    const cr = Math.cos(phi), sr = Math.sin(phi);
    const place = (x, y) => [x * sr + y * cr, -x * cr + y * sr];

    const front = [], back = [];
    for (const [x, y] of poly) {
      const w = place(x, y);
      front.push(mb.vert(w[0], w[1], z1, 0, 0, 1, -1, -1, part, chevron));
      back.push(mb.vert(w[0], w[1], z0, 0, 0, -1, -1, -1, part, chevron));
    }
    for (let k = 1; k < poly.length - 1; k++) {
      mb.tri(front[0], front[k], front[k + 1]);
      mb.tri(back[0], back[k + 1], back[k]);
    }
    for (let k = 0; k < poly.length; k++) {
      const [x0, y0] = poly[k], [x1, y1] = poly[(k + 1) % poly.length];
      let nx = y1 - y0, ny = -(x1 - x0);
      const l = Math.hypot(nx, ny);
      const n = place(nx / l, ny / l);
      const p0 = place(x0, y0), p1 = place(x1, y1);
      const a = mb.vert(p0[0], p0[1], z0, n[0], n[1], 0, -1, -1, part, chevron);
      const b = mb.vert(p1[0], p1[1], z0, n[0], n[1], 0, -1, -1, part, chevron);
      const c = mb.vert(p1[0], p1[1], z1, n[0], n[1], 0, -1, -1, part, chevron);
      const d = mb.vert(p0[0], p0[1], z1, n[0], n[1], 0, -1, -1, part, chevron);
      mb.quad(a, b, c, d);
    }
  }

  /* Chevron k sits 40 degrees clockwise from chevron k-1; chevron 0 is at the top. */
  function chevronAngle(k) {
    return Math.PI / 2 - (k * TAU) / CHEVRONS;
  }

  function buildGate() {
    const mb = new MeshBuilder();
    const segments = 240;

    /* Outer ring, static. */
    lathe(mb, [
      [0.865, 0.06], [0.885, 0.085], [0.975, 0.085], [1.0, 0.055],
      [1.0, -0.055], [0.975, -0.085], [0.885, -0.085], [0.865, -0.06],
    ], segments, PART.RING, null);

    /* Inner ring, the one that spins. Edge 1 is its front face and carries the glyph strip:
       u runs clockwise so glyphs read left to right at the top, and the offset centres
       glyph 0 under the top chevron when the ring angle is zero. */
    lathe(mb, [
      [0.72, 0.04], [0.74, 0.06], [0.862, 0.06],
      [0.862, -0.06], [0.74, -0.06], [0.72, -0.04],
    ], segments, PART.GLYPHS, (edge, end, f) =>
      edge === 1 ? [-f + 0.25 + 0.5 / GLYPHS, end === 0 ? 1 : 0] : null);

    /* Chevrons: a clamp over the outer ring, with a V-shaped lamp and a gem on its face. */
    for (let k = 0; k < CHEVRONS; k++) {
      const phi = chevronAngle(k);
      prism(mb, [[-0.055, 0.852], [0.055, 0.852], [0.122, 1.045], [-0.122, 1.045]], -0.1, 0.105, phi, PART.CHEVRON, k);
      prism(mb, [[-0.098, 1.03], [0, 0.882], [0, 0.944], [-0.056, 1.03]], 0.105, 0.124, phi, PART.LIGHT, k);
      prism(mb, [[0, 0.882], [0.098, 1.03], [0.056, 1.03], [0, 0.944]], 0.105, 0.124, phi, PART.LIGHT, k);
      prism(mb, [[-0.034, 1.03], [0, 0.978], [0.034, 1.03]], 0.105, 0.124, phi, PART.LIGHT, k);
    }

    return {
      vertices: new Float32Array(mb.vertices),
      indices: new Uint16Array(mb.indices),
    };
  }

  /* Where each chevron's lamp sits, used as a small point light. */
  function chevronLightPositions() {
    const out = new Float32Array(CHEVRONS * 3);
    for (let k = 0; k < CHEVRONS; k++) {
      const phi = chevronAngle(k);
      out[k * 3] = Math.cos(phi) * 0.95;
      out[k * 3 + 1] = Math.sin(phi) * 0.95;
      out[k * 3 + 2] = 0.2;
    }
    return out;
  }

  /* A (u, v) grid. The splash shader turns it into a tube: u along the jet, v around it. */
  function buildGrid(nu, nv) {
    const vertices = new Float32Array((nu + 1) * (nv + 1) * 2);
    const indices = new Uint16Array(nu * nv * 6);
    let p = 0;
    for (let i = 0; i <= nu; i++) {
      for (let j = 0; j <= nv; j++) {
        vertices[p++] = i / nu;
        vertices[p++] = j / nv;
      }
    }
    p = 0;
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        const a = i * (nv + 1) + j, b = a + 1, c = a + nv + 1, d = c + 1;
        indices[p++] = a; indices[p++] = c; indices[p++] = b;
        indices[p++] = b; indices[p++] = c; indices[p++] = d;
      }
    }
    return { vertices, indices };
  }

  /* Bright stars drawn as points: direction(3) colour(3) size(1) twinkle phase(1).
     Half of them crowd toward the same band the nebula shader uses. */
  function buildStars(count) {
    const rand = rng(20261212);
    const data = new Float32Array(count * 8);
    const band = [0.35, 0.85, 0.4];
    const bl = Math.hypot(band[0], band[1], band[2]);
    const tints = [
      [0.62, 0.74, 1.0], [0.8, 0.88, 1.0], [1.0, 1.0, 1.0],
      [1.0, 0.93, 0.8], [1.0, 0.8, 0.58], [1.0, 0.66, 0.45],
    ];
    for (let i = 0; i < count; i++) {
      let x, y, z;
      for (let tries = 0; tries < 8; tries++) {
        z = rand() * 2 - 1;
        const a = rand() * TAU, r = Math.sqrt(1 - z * z);
        x = Math.cos(a) * r; y = Math.sin(a) * r;
        const lat = (x * band[0] + y * band[1] + z * band[2]) / bl;
        if (i % 2 === 0 || rand() < Math.exp(-lat * lat * 7)) break;
      }
      const m = rand();
      const tint = tints[Math.floor(rand() * tints.length)];
      const brightness = 0.1 + 0.5 * m * m + 2.6 * Math.pow(m, 14);
      const o = i * 8;
      data[o] = x; data[o + 1] = y; data[o + 2] = z;
      data[o + 3] = tint[0] * brightness;
      data[o + 4] = tint[1] * brightness;
      data[o + 5] = tint[2] * brightness;
      data[o + 6] = 2.2 + 1.6 * m + 3.5 * Math.pow(m, 14);
      data[o + 7] = rand();
    }
    return data;
  }

  /* Four random numbers per spray droplet; the shader derives the whole trajectory from them. */
  function buildSpraySeeds(count) {
    const rand = rng(7);
    const data = new Float32Array(count * 4);
    for (let i = 0; i < data.length; i++) data[i] = rand();
    return data;
  }

  /* The strip of made-up constellation glyphs engraved on the inner ring. */
  function drawGlyphStrip() {
    const W = 4096, H = 128;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const g = canvas.getContext('2d');
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    g.strokeStyle = '#fff';
    g.fillStyle = '#fff';
    g.lineCap = 'round';
    g.lineJoin = 'round';
    const rand = rng(1947);
    const cell = W / GLYPHS;

    for (let i = 0; i <= GLYPHS; i++) {
      g.globalAlpha = 0.6;
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(i * cell, 12);
      g.lineTo(i * cell, H - 12);
      g.stroke();
    }
    g.globalAlpha = 1;
    for (let i = 0; i < GLYPHS; i++) {
      const cx = (i + 0.5) * cell, cy = H / 2;
      const n = 4 + Math.floor(rand() * 3);
      const pts = [];
      for (let k = 0; k < n; k++) {
        pts.push([cx + (rand() - 0.5) * cell * 0.6, cy + (rand() - 0.5) * H * 0.58]);
      }
      g.lineWidth = 5;
      g.beginPath();
      pts.forEach((p, k) => (k ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
      if (rand() < 0.35) g.closePath();
      g.stroke();
      for (const p of pts) {
        if (rand() < 0.6) {
          g.beginPath();
          g.arc(p[0], p[1], 6.5, 0, TAU);
          g.fill();
        }
      }
    }
    g.globalAlpha = 0.7;
    g.fillRect(0, 3, W, 4);
    g.fillRect(0, H - 7, W, 4);
    return canvas;
  }

  /* Shown inside the gate if the real picture cannot be downloaded. */
  function drawFallbackPicture() {
    const size = 720;
    const canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    const g = canvas.getContext('2d');
    const bg = g.createLinearGradient(0, 0, size, size);
    bg.addColorStop(0, '#e9b7d6');
    bg.addColorStop(0.55, '#b98fd0');
    bg.addColorStop(1, '#5d6fc4');
    g.fillStyle = bg;
    g.fillRect(0, 0, size, size);
    g.fillStyle = '#1b1f3a';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = '800 74px system-ui, "Segoe UI", Helvetica, Arial, sans-serif';
    g.fillText('NEVER GONNA', size / 2, size / 2 - 78);
    g.fillText('GIVE YOU UP', size / 2, size / 2 + 6);
    g.font = '500 26px system-ui, "Segoe UI", Helvetica, Arial, sans-serif';
    g.globalAlpha = 0.75;
    g.fillText('the picture could not be loaded', size / 2, size / 2 + 96);
    return canvas;
  }

  SG.geometry = {
    GLYPHS, CHEVRONS, HORIZON_RADIUS,
    buildGate, chevronLightPositions, buildGrid, buildStars, buildSpraySeeds,
    drawGlyphStrip, drawFallbackPicture,
  };
})();

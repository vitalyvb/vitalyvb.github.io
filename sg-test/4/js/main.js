/* main.js: WebGL2 renderer, the dialing/opening timeline and the camera. */
(function () {
  'use strict';
  const SG = window.SG;
  const { TAU, saturate, lerp, smoothstep, easeInOutCubic, easeOutCubic, mat4, rotationMat3 } = SG.util;
  const G = SG.geometry;
  const S = SG.shaders;

  const CONFIG = {
    fov: (40 * Math.PI) / 180,
    maxPixelRatio: 2,
    maxPixels: 3.7e6, /* render at most about 2560x1440, then let the browser scale up */
    skySize: 1024,
    starCount: 2600,
    sprayCount: 5000,
    bloomLevels: 6,
    bloomStrength: 0.15,
    /* Tried in order; the first that loads is shown in the gate. cx, cy: centre of the
       circle to show, as fractions of the image; radius: as a fraction of its height.
       To use your own picture, put its URL first (it has to be served over http(s), or
       sent with CORS headers, for WebGL to accept it). */
    pictures: [
      { url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxres3.jpg', cx: 0.47, cy: 0.46, radius: 0.455 },
      { url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg', cx: 0.665, cy: 0.44, radius: 0.4 },
    ],
  };

  /* ?t=12 starts the sequence at 12 s; adding &freeze holds it there. */
  const query = new URLSearchParams(location.search);
  const startAt = parseFloat(query.get('t')) || 0;
  const frozen = query.has('freeze');

  const canvas = document.getElementById('scene');
  const gl = canvas.getContext('webgl2', {
    antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance',
  });
  if (!gl) {
    document.body.classList.add('unsupported');
    return;
  }

  /* ---- Timeline -------------------------------------------------------------------- */

  /* Chevrons light down the right side, then up the left, and the top one locks last.
     The two at the bottom stay dark, as for a seven-symbol address. */
  const CHEVRON_ORDER = [1, 2, 3, 6, 7, 8, 0];
  const SPLASH_LENGTH = 2.0;

  const TL = (function buildTimeline() {
    const tl = { dialStart: 1.3, spins: [], locks: [] };
    const steps = [9, 13, 7, 11, 6, 10, 8]; /* glyphs the ring travels for each symbol */
    let t = tl.dialStart, angle = 0, dir = 1;
    for (let i = 0; i < steps.length; i++) {
      const duration = 0.42 + steps[i] * 0.026;
      const from = angle;
      angle += (dir * steps[i] * TAU) / G.GLYPHS;
      dir = -dir;
      tl.spins.push({ t0: t, t1: t + duration, a0: from, a1: angle });
      t += duration + 0.04;
      tl.locks.push({ t, chevron: CHEVRON_ORDER[i] });
      t += 0.3;
    }
    tl.open = t + 0.3;
    tl.splash = tl.open + 0.14;
    tl.splashOut = 0.4;
    tl.splashHold = 0.28;
    tl.splashIn = 0.78;
    tl.settle = tl.splash + tl.splashOut + tl.splashHold + tl.splashIn;
    tl.picture = tl.settle + 1.0;
    tl.pictureDuration = 3.4;
    tl.done = tl.picture + tl.pictureDuration;
    return tl;
  })();

  const state = {
    ringAngle: 0,
    glow: new Float32Array(G.CHEVRONS),
    shift: new Float32Array(G.CHEVRONS),
    locked: 0,
    open: 0, surge: 0, flash: 0, ripple: 0, picture: 0, fade: 0,
    splashAge: -1, splashLength: 0, splashRetract: 0, splashOpacity: 0,
    lightIntensity: 0, lightZ: 0.28,
    shake: 0,
  };

  /* Everything on screen is a pure function of the sequence time t (seconds). */
  function evaluate(t) {
    const s = state;

    s.ringAngle = 0;
    for (const spin of TL.spins) {
      if (t >= spin.t1) s.ringAngle = spin.a1;
      else if (t > spin.t0) s.ringAngle = lerp(spin.a0, spin.a1, easeInOutCubic((t - spin.t0) / (spin.t1 - spin.t0)));
    }

    /* On each symbol the top chevron clunks down and flashes, then a side chevron stays lit. */
    s.glow.fill(0);
    s.shift.fill(0);
    s.locked = 0;
    TL.locks.forEach((lock, i) => {
      const dt = t - lock.t;
      if (dt < 0) return;
      s.locked = i + 1;
      const clunk = dt < 0.34 ? Math.sin((Math.PI * dt) / 0.34) : 0;
      s.shift[0] = Math.max(s.shift[0], clunk);
      if (i < TL.locks.length - 1) {
        s.glow[0] = Math.max(s.glow[0], clunk);
        s.glow[lock.chevron] = smoothstep(0.1, 0.24, dt);
      } else {
        s.glow[0] = smoothstep(0, 0.14, dt);
      }
    });

    const sinceOpen = t - TL.open;
    const isOpen = sinceOpen > 0;
    s.open = isOpen ? easeOutCubic(saturate(sinceOpen / 0.34)) : 0;
    s.flash = isOpen ? smoothstep(0, 0.05, sinceOpen) * Math.exp(-sinceOpen / 0.2) * 0.7 : 0;
    if (isOpen) {
      const kick = 1 + 0.9 * Math.exp(-sinceOpen / 0.7);
      for (let i = 0; i < s.glow.length; i++) s.glow[i] *= kick;
    }

    /* The splash: shoots out, hangs, then is pulled back into the pool. */
    const age = t - TL.splash;
    const splashEnd = TL.splashOut + TL.splashHold + TL.splashIn;
    s.splashAge = age;
    s.splashLength = 0;
    s.splashRetract = 0;
    s.splashOpacity = 0;
    if (age > 0 && age < splashEnd) {
      s.splashOpacity = 1;
      if (age < TL.splashOut) {
        s.splashLength = SPLASH_LENGTH * easeOutCubic(age / TL.splashOut);
      } else if (age < TL.splashOut + TL.splashHold) {
        const h = (age - TL.splashOut) / TL.splashHold;
        s.splashLength = SPLASH_LENGTH * (1 - 0.06 * h * h);
      } else {
        const r = (age - TL.splashOut - TL.splashHold) / TL.splashIn;
        s.splashRetract = r;
        s.splashLength = SPLASH_LENGTH * 0.94 * (1 - Math.pow(r, 1.7));
        s.splashOpacity = 1 - smoothstep(0.8, 1, r);
      }
    }

    s.surge = isOpen ? Math.max(Math.exp(-sinceOpen / 0.3), 0.6 * s.splashOpacity * (1 - s.splashRetract)) : 0;
    if (!isOpen) s.ripple = 0;
    else if (t < TL.settle) s.ripple = 0.5 + 0.65 * s.splashRetract;
    else s.ripple = 0.1 + 1.05 * Math.exp(-(t - TL.settle) / 1.0);

    s.picture = easeInOutCubic(saturate((t - TL.picture) / TL.pictureDuration));
    s.lightIntensity = s.open * (1.2 + 2.4 * s.surge) * (1 - 0.4 * s.picture);
    s.lightZ = 0.28 + s.splashLength * 0.45;
    s.shake = age > 0 ? 0.014 * Math.exp(-age / 0.45) : 0;
    s.fade = smoothstep(0, 1.4, t);
  }

  /* Starts off to one side so the splash is seen in profile, then swings round to face the gate. */
  function camera(t, wall, aspect) {
    const fit = Math.min(1, aspect * 0.95); /* pull back on narrow screens */
    const tanHalf = Math.tan(CONFIG.fov / 2);
    const frontDistance = 1.06 / (0.74 * tanHalf);

    const approach = smoothstep(0, TL.open, t);
    let yaw = lerp(-0.9, -0.72, approach);
    let pitch = lerp(0.14, 0.09, approach);
    let distance = lerp(5.9, 4.7, approach);
    let targetZ = 0.5;

    const turn = easeInOutCubic(saturate((t - (TL.settle - 0.3)) / 4.4));
    yaw = lerp(yaw, 0, turn) + 0.035 * Math.sin(wall * 0.23) * turn;
    pitch = lerp(pitch, 0, turn) + 0.012 * Math.sin(wall * 0.31 + 1) * turn;
    distance = lerp(distance, frontDistance, turn) / fit;
    targetZ = lerp(targetZ, 0, turn);
    /* Aim a little below the gate so it sits above centre, clear of the readout. */
    const targetY = -0.075 * 2 * tanHalf * distance;

    const shake = state.shake;
    const eye = [
      Math.sin(yaw) * Math.cos(pitch) * distance + shake * Math.sin(wall * 71),
      targetY + Math.sin(pitch) * distance + shake * Math.sin(wall * 83 + 2),
      targetZ + Math.cos(yaw) * Math.cos(pitch) * distance,
    ];
    const view = mat4.lookAt(eye, [0, targetY, targetZ], [0, 1, 0]);
    const proj = mat4.perspective(CONFIG.fov, aspect, 0.1, 60);
    return { eye, view, proj, tanHalf };
  }

  /* ---- GL helpers ------------------------------------------------------------------ */

  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error('Shader compile failed: ' + gl.getShaderInfoLog(shader));
    }
    return shader;
  }

  function program(vs, fs) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error('Program link failed: ' + gl.getProgramInfoLog(p));
    }
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(p, i).name;
      u[name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, name);
    }
    return { p, u };
  }

  function vertexArray(data, layout, indices) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const stride = layout.reduce((sum, size) => sum + size, 0) * 4;
    let offset = 0;
    layout.forEach((size, location) => {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
      offset += size * 4;
    });
    if (indices) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    }
    gl.bindVertexArray(null);
    return vao;
  }

  /* HDR render targets where the GPU allows it; plain 8-bit otherwise (bloom is weaker). */
  const hdr = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
  const colorFormat = hdr ? gl.RGBA16F : gl.RGBA8;
  let samples = 0;
  {
    const supported = gl.getInternalformatParameter(gl.RENDERBUFFER, colorFormat, gl.SAMPLES);
    if (supported) for (const n of supported) if (n <= 4 && n > samples) samples = n;
  }

  function colorTexture(w, h) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, colorFormat, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  function target(w, h) {
    const tex = colorTexture(w, h);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fbo, w, h };
  }

  function renderbuffer(format, w, h, attachment) {
    const rb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    if (samples > 0) gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, w, h);
    else gl.renderbufferStorage(gl.RENDERBUFFER, format, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, rb);
    return rb;
  }

  let W = 0, H = 0;
  let targets = null;

  function createTargets() {
    if (targets) {
      for (const t of [targets.scene, ...targets.bloom]) {
        gl.deleteTexture(t.tex);
        gl.deleteFramebuffer(t.fbo);
      }
      for (const rb of targets.renderbuffers) gl.deleteRenderbuffer(rb);
      if (targets.drawFbo !== targets.scene.fbo) gl.deleteFramebuffer(targets.drawFbo);
    }
    const scene = target(W, H);
    const renderbuffers = [];
    let drawFbo = scene.fbo;
    if (samples > 0) {
      drawFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, drawFbo);
      renderbuffers.push(renderbuffer(colorFormat, W, H, gl.COLOR_ATTACHMENT0));
      renderbuffers.push(renderbuffer(gl.DEPTH_COMPONENT24, W, H, gl.DEPTH_ATTACHMENT));
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        /* Multisampling this format is not supported here: start again without it. */
        gl.deleteFramebuffer(drawFbo);
        renderbuffers.forEach((rb) => gl.deleteRenderbuffer(rb));
        gl.deleteTexture(scene.tex);
        gl.deleteFramebuffer(scene.fbo);
        samples = 0;
        targets = null;
        return createTargets();
      }
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fbo);
      renderbuffers.push(renderbuffer(gl.DEPTH_COMPONENT24, W, H, gl.DEPTH_ATTACHMENT));
    }
    const bloom = [];
    for (let i = 0; i < CONFIG.bloomLevels; i++) {
      const w = W >> (i + 1), h = H >> (i + 1);
      if (w < 4 || h < 4) break;
      bloom.push(target(w, h));
    }
    targets = { scene, drawFbo, renderbuffers, bloom };
  }

  function resize() {
    const area = Math.max(1, canvas.clientWidth * canvas.clientHeight);
    const ratio = Math.min(window.devicePixelRatio || 1, CONFIG.maxPixelRatio, Math.sqrt(CONFIG.maxPixels / area));
    const w = Math.max(16, Math.round(canvas.clientWidth * ratio));
    const h = Math.max(16, Math.round(canvas.clientHeight * ratio));
    if (w === W && h === H) return;
    W = w; H = h;
    canvas.width = w;
    canvas.height = h;
    createTargets();
  }

  /* ---- Resources ------------------------------------------------------------------- */

  const prog = {
    skyBake: program(S.fullscreenVS, S.skyBakeFS),
    sky: program(S.fullscreenVS, S.skyFS),
    star: program(S.starVS, S.starFS),
    gate: program(S.gateVS, S.gateFS),
    horizon: program(S.horizonVS, S.horizonFS),
    splash: program(S.splashVS, S.splashFS),
    spray: program(S.sprayVS, S.sprayFS),
    downsample: program(S.fullscreenVS, S.downsampleFS),
    upsample: program(S.fullscreenVS, S.upsampleFS),
    composite: program(S.fullscreenVS, S.compositeFS),
  };

  const emptyVao = gl.createVertexArray();
  const gate = G.buildGate();
  const gateVao = vertexArray(gate.vertices, [3, 3, 2, 2], gate.indices);
  const splashGrid = G.buildGrid(120, 96);
  const splashVao = vertexArray(splashGrid.vertices, [2], splashGrid.indices);
  const horizonVao = vertexArray(new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]), [2]);
  const starVao = vertexArray(G.buildStars(CONFIG.starCount), [3, 4, 1]);
  const sprayVao = vertexArray(G.buildSpraySeeds(CONFIG.sprayCount), [4]);
  const chevronPositions = G.chevronLightPositions();

  function imageTexture(source, repeat) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    if (aniso) {
      const max = gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
      gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, max));
    }
    return tex;
  }

  const glyphTexture = imageTexture(G.drawGlyphStrip(), true);

  /* The picture in the gate. A drawn placeholder stands in until (or unless) the real
     one arrives; the crop is centre.xy and radius.xy in texture coordinates. */
  let pictureTexture = imageTexture(G.drawFallbackPicture(), false);
  let pictureCrop = [0.5, 0.5, 0.5, 0.5];

  function loadPicture(index) {
    const entry = CONFIG.pictures[index];
    if (!entry) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const tex = imageTexture(img, false);
        gl.deleteTexture(pictureTexture);
        pictureTexture = tex;
        pictureCrop = [entry.cx, entry.cy, (entry.radius * img.height) / img.width, entry.radius];
      } catch (err) {
        /* The browser refused to hand the pixels to WebGL (no CORS approval). */
        loadPicture(index + 1);
      }
    };
    img.onerror = () => loadPicture(index + 1);
    img.src = entry.url;
  }
  loadPicture(0);

  /* Paint the nebula into a cube map once, so the sky costs one texture lookup per frame. */
  const skyTexture = (function bakeSky() {
    const size = Math.min(CONFIG.skySize, gl.getParameter(gl.MAX_CUBE_MAP_TEXTURE_SIZE));
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, tex);
    gl.texStorage2D(gl.TEXTURE_CUBE_MAP, 1, gl.RGBA8, size, size);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, size, size);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(prog.skyBake.p);
    gl.uniform1f(prog.skyBake.u.uSize, size);
    gl.bindVertexArray(emptyVao);
    for (let face = 0; face < 6; face++) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, tex, 0);
      gl.uniform1i(prog.skyBake.u.uFace, face);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    return tex;
  })();

  /* ---- Frame ----------------------------------------------------------------------- */

  function bindTexture(unit, kind, tex, location) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(kind, tex);
    gl.uniform1i(location, unit);
  }

  function render(wall) {
    const s = state;
    const aspect = W / H;
    const cam = camera(sequenceTime, wall, aspect);
    const viewProj = mat4.multiply(cam.proj, cam.view);
    const v = cam.view;
    const ratio = W / Math.max(1, canvas.clientWidth);

    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.drawFbo);
    gl.viewport(0, 0, W, H);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    /* Sky: the baked nebula, then the bright stars on top. The whole sky turns slowly. */
    const skyRot = rotationMat3([0.25, 1, 0.15], 0.6 + wall * 0.011);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    gl.useProgram(prog.sky.p);
    gl.bindVertexArray(emptyVao);
    bindTexture(0, gl.TEXTURE_CUBE_MAP, skyTexture, prog.sky.u.uSky);
    gl.uniform3f(prog.sky.u.uRight, v[0], v[4], v[8]);
    gl.uniform3f(prog.sky.u.uUp, v[1], v[5], v[9]);
    gl.uniform3f(prog.sky.u.uForward, -v[2], -v[6], -v[10]);
    gl.uniform2f(prog.sky.u.uTan, cam.tanHalf * aspect, cam.tanHalf);
    gl.uniformMatrix3fv(prog.sky.u.uSkyRot, false, skyRot);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const viewRotation = new Float32Array(v);
    viewRotation[12] = viewRotation[13] = viewRotation[14] = 0;
    const starViewProj = mat4.multiply(mat4.multiply(cam.proj, viewRotation), mat4.fromMat3Transposed(skyRot));
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(prog.star.p);
    gl.bindVertexArray(starVao);
    gl.uniformMatrix4fv(prog.star.u.uViewProj, false, starViewProj);
    gl.uniform1f(prog.star.u.uTime, wall);
    gl.uniform1f(prog.star.u.uPixelRatio, ratio);
    gl.drawArrays(gl.POINTS, 0, CONFIG.starCount);

    /* The gate: one mesh, one draw call. */
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.useProgram(prog.gate.p);
    gl.bindVertexArray(gateVao);
    gl.uniformMatrix4fv(prog.gate.u.uViewProj, false, viewProj);
    gl.uniform3fv(prog.gate.u.uCamPos, cam.eye);
    gl.uniform1f(prog.gate.u.uRingAngle, s.ringAngle);
    gl.uniform1fv(prog.gate.u.uChevShift, s.shift);
    gl.uniform1fv(prog.gate.u.uChevGlow, s.glow);
    gl.uniform3fv(prog.gate.u.uChevPos, chevronPositions);
    gl.uniform4f(prog.gate.u.uHorizonLight, 0, 0, s.lightZ, s.lightIntensity);
    bindTexture(0, gl.TEXTURE_2D, glyphTexture, prog.gate.u.uGlyphs);
    gl.drawElements(gl.TRIANGLES, gate.indices.length, gl.UNSIGNED_SHORT, 0);

    if (s.open > 0) {
      /* Event horizon, with premultiplied alpha for its soft opening edge. */
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.useProgram(prog.horizon.p);
      gl.bindVertexArray(horizonVao);
      gl.uniformMatrix4fv(prog.horizon.u.uViewProj, false, viewProj);
      gl.uniform1f(prog.horizon.u.uRadius, G.HORIZON_RADIUS);
      gl.uniform1f(prog.horizon.u.uTime, wall);
      gl.uniform1f(prog.horizon.u.uOpen, s.open);
      gl.uniform1f(prog.horizon.u.uRipple, s.ripple);
      gl.uniform1f(prog.horizon.u.uSurge, s.surge);
      gl.uniform1f(prog.horizon.u.uPicture, s.picture);
      gl.uniform3fv(prog.horizon.u.uCamPos, cam.eye);
      gl.uniform4fv(prog.horizon.u.uCrop, pictureCrop);
      bindTexture(0, gl.TEXTURE_2D, pictureTexture, prog.horizon.u.uPictureTex);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      if (s.splashOpacity > 0) {
        gl.depthMask(true);
        gl.useProgram(prog.splash.p);
        gl.bindVertexArray(splashVao);
        gl.uniformMatrix4fv(prog.splash.u.uViewProj, false, viewProj);
        gl.uniform3fv(prog.splash.u.uCamPos, cam.eye);
        gl.uniform1f(prog.splash.u.uLength, s.splashLength);
        gl.uniform1f(prog.splash.u.uAge, s.splashAge);
        gl.uniform1f(prog.splash.u.uRetract, s.splashRetract);
        gl.uniform1f(prog.splash.u.uOpacity, s.splashOpacity);
        gl.drawElements(gl.TRIANGLES, splashGrid.indices.length, gl.UNSIGNED_SHORT, 0);
      }

      if (s.splashAge > 0 && s.splashAge < 2.1) {
        gl.depthMask(false);
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.useProgram(prog.spray.p);
        gl.bindVertexArray(sprayVao);
        gl.uniformMatrix4fv(prog.spray.u.uViewProj, false, viewProj);
        gl.uniform1f(prog.spray.u.uAge, s.splashAge);
        gl.uniform1f(prog.spray.u.uPixelsPerUnit, H / (2 * cam.tanHalf));
        gl.drawArrays(gl.POINTS, 0, CONFIG.sprayCount);
      }
    }

    /* Resolve the multisampled scene into a texture the post passes can read. */
    if (targets.drawFbo !== targets.scene.fbo) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, targets.drawFbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, targets.scene.fbo);
      gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }

    /* Bloom: shrink the bright parts step by step, then add the levels back together. */
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(emptyVao);
    gl.useProgram(prog.downsample.p);
    let source = targets.scene;
    targets.bloom.forEach((level, i) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, level.fbo);
      gl.viewport(0, 0, level.w, level.h);
      bindTexture(0, gl.TEXTURE_2D, source.tex, prog.downsample.u.uTex);
      gl.uniform2f(prog.downsample.u.uTexel, 1 / source.w, 1 / source.h);
      gl.uniform1f(prog.downsample.u.uThreshold, i === 0 ? (hdr ? 1.0 : 0.75) : -1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      source = level;
    });
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(prog.upsample.p);
    for (let i = targets.bloom.length - 1; i > 0; i--) {
      const from = targets.bloom[i], to = targets.bloom[i - 1];
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
      gl.viewport(0, 0, to.w, to.h);
      bindTexture(0, gl.TEXTURE_2D, from.tex, prog.upsample.u.uTex);
      gl.uniform2f(prog.upsample.u.uTexel, 1 / from.w, 1 / from.h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.useProgram(prog.composite.p);
    bindTexture(0, gl.TEXTURE_2D, targets.scene.tex, prog.composite.u.uScene);
    bindTexture(1, gl.TEXTURE_2D, targets.bloom[0].tex, prog.composite.u.uBloom);
    gl.uniform1f(prog.composite.u.uBloomStrength, hdr ? CONFIG.bloomStrength : CONFIG.bloomStrength * 1.6);
    gl.uniform1f(prog.composite.u.uFade, s.fade);
    gl.uniform1f(prog.composite.u.uFlash, s.flash);
    gl.uniform1f(prog.composite.u.uTime, wall);
    gl.uniform1f(prog.composite.u.uAspect, aspect);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /* ---- Readout --------------------------------------------------------------------- */

  const statusEl = document.getElementById('status');
  const pips = Array.from(document.querySelectorAll('#pips i'));
  let shownStatus = '';
  let shownLocked = -1;
  const CAPTION_DELAY = 2.5; /* seconds into the picture's emergence before it is named */

  function updateReadout(t) {
    const s = state;
    let text;
    if (t < TL.dialStart) text = 'Offworld activation';
    else if (s.locked === 0) text = 'Incoming wormhole';
    else if (t < TL.open) text = s.locked < 7 ? 'Chevron ' + s.locked + ' encoded' : 'Chevron 7 locked';
    else if (t < TL.picture + CAPTION_DELAY) text = 'Wormhole established';
    else text = 'Never gonna give you up';
    if (text !== shownStatus) {
      shownStatus = text;
      statusEl.textContent = text;
    }
    if (s.locked !== shownLocked) {
      shownLocked = s.locked;
      pips.forEach((pip, i) => pip.classList.toggle('on', i < s.locked));
    }
    document.body.classList.toggle('arrived', t >= TL.picture + CAPTION_DELAY);
    document.body.classList.toggle('done', t >= TL.done);
  }

  /* ---- Loop ------------------------------------------------------------------------ */

  let sequenceTime = startAt;
  let wallTime = 0;
  let previous = null;

  function frame(now) {
    /* Clamp the step so the sequence pauses, rather than skips ahead, in a hidden tab.
       Frame timestamps are only compared with each other: the first one can be earlier
       than the moment this script started. */
    const dt = previous === null ? 0 : Math.min(Math.max((now - previous) / 1000, 0), 0.1);
    previous = now;
    wallTime += dt;
    if (!frozen) sequenceTime += dt;
    resize();
    evaluate(sequenceTime);
    render(wallTime);
    updateReadout(sequenceTime);
    requestAnimationFrame(frame);
  }

  function replay() {
    sequenceTime = 0;
  }
  document.getElementById('replay').addEventListener('click', replay);
  window.addEventListener('keydown', (event) => {
    if (event.key === 'r' || event.key === 'R') replay();
  });

  canvas.addEventListener('webglcontextlost', (event) => event.preventDefault());
  canvas.addEventListener('webglcontextrestored', () => location.reload());

  requestAnimationFrame(frame);
})();

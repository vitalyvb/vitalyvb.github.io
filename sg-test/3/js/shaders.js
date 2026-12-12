/* shaders.js: all GLSL (WebGL2 / GLSL ES 3.00). Colours are linear HDR until the final pass. */
(function () {
  'use strict';
  const SG = (window.SG = window.SG || {});

  const HEAD = '#version 300 es\nprecision highp float;\nprecision highp int;\n';

  const NOISE = `
float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float hash31(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
}
float vnoise3(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float a = mix(hash31(i), hash31(i + vec3(1.0, 0.0, 0.0)), u.x);
  float b = mix(hash31(i + vec3(0.0, 1.0, 0.0)), hash31(i + vec3(1.0, 1.0, 0.0)), u.x);
  float c = mix(hash31(i + vec3(0.0, 0.0, 1.0)), hash31(i + vec3(1.0, 0.0, 1.0)), u.x);
  float d = mix(hash31(i + vec3(0.0, 1.0, 1.0)), hash31(i + vec3(1.0, 1.0, 1.0)), u.x);
  return mix(mix(a, b, u.y), mix(c, d, u.y), u.z);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.02 + vec2(13.7, 7.3); a *= 0.5; }
  return s;
}
float fbm3(vec3 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * vnoise3(p); p = p * 2.02 + vec3(13.7, 7.3, 3.1); a *= 0.5; }
  return s;
}
`;

  /* One triangle that covers the screen; needs no vertex buffer. */
  const fullscreenVS = HEAD + `
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  /* ---- Sky ------------------------------------------------------------------------- */

  /* Runs once per cube face at start-up: nebula clouds plus a dusting of faint stars.
     Stored with a square-root curve so the dark gradients survive 8 bits. */
  const skyBakeFS = HEAD + NOISE + `
uniform int uFace;
uniform float uSize;
out vec4 o;
void main() {
  vec2 st = gl_FragCoord.xy / uSize * 2.0 - 1.0;
  vec3 d;
  if (uFace == 0) d = vec3(1.0, -st.y, -st.x);
  else if (uFace == 1) d = vec3(-1.0, -st.y, st.x);
  else if (uFace == 2) d = vec3(st.x, 1.0, st.y);
  else if (uFace == 3) d = vec3(st.x, -1.0, -st.y);
  else if (uFace == 4) d = vec3(st.x, -st.y, 1.0);
  else d = vec3(-st.x, -st.y, -1.0);
  d = normalize(d);

  float lat = dot(d, normalize(vec3(0.35, 0.85, 0.4)));
  float band = exp(-lat * lat * 7.0);

  vec3 q = d * 2.4;
  float w = fbm3(q * 0.9 + 4.2);
  float n1 = fbm3(q + w * 1.6);
  float n2 = fbm3(q * 2.1 + vec3(9.1, 2.7, 5.3) + w * 0.8);
  float n3 = fbm3(q * 4.5 + 20.0);

  vec3 col = vec3(0.0007, 0.0009, 0.0022);
  float cloud = smoothstep(0.42, 0.85, n1);
  col += vec3(0.020, 0.048, 0.16) * cloud * cloud * (0.12 + 1.25 * band);
  col += vec3(0.12, 0.028, 0.11) * pow(smoothstep(0.46, 0.9, n2), 2.0) * (0.05 + 0.85 * band);
  col += vec3(0.008, 0.07, 0.08) * pow(smoothstep(0.5, 0.95, n3 * 0.5 + n1 * 0.5), 2.0) * 0.5;
  col += vec3(0.045, 0.04, 0.055) * band * band * (0.3 + 0.7 * n1) * 0.3;
  col *= 1.0 - 0.78 * band * smoothstep(0.42, 0.72, n3);

  for (int k = 0; k < 2; k++) {
    vec3 g = d * (k == 0 ? 190.0 : 330.0);
    vec3 id = floor(g);
    vec3 f = fract(g) - 0.5;
    float h = hash31(id + float(k) * 17.0);
    float s = step(mix(0.990, 0.972, band), h) * smoothstep(0.42, 0.0, length(f));
    float mag = fract(h * 731.7);
    vec3 tint = mix(vec3(0.6, 0.75, 1.0), vec3(1.0, 0.85, 0.7), fract(h * 91.3));
    col += s * tint * (0.05 + 0.45 * mag * mag * mag);
  }
  o = vec4(sqrt(col), 1.0);
}`;

  const skyFS = HEAD + `
in vec2 vUv;
uniform samplerCube uSky;
uniform vec3 uRight, uUp, uForward;
uniform vec2 uTan;
uniform mat3 uSkyRot;
out vec4 o;
void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = normalize(uForward + ndc.x * uTan.x * uRight + ndc.y * uTan.y * uUp);
  vec3 c = texture(uSky, uSkyRot * rd).rgb;
  o = vec4(c * c, 1.0);
}`;

  const starVS = HEAD + `
layout(location = 0) in vec3 aDir;
layout(location = 1) in vec4 aColorSize;
layout(location = 2) in float aPhase;
uniform mat4 uViewProj;
uniform float uTime, uPixelRatio;
out vec3 vColor;
void main() {
  gl_Position = uViewProj * vec4(aDir, 1.0);
  float twinkle = 0.82 + 0.18 * sin(uTime * (0.7 + aPhase * 2.3) + aPhase * 50.0);
  vColor = aColorSize.rgb * twinkle;
  gl_PointSize = aColorSize.a * uPixelRatio;
}`;

  const starFS = HEAD + `
in vec3 vColor;
out vec4 o;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = exp(-d * d * 5.0) * smoothstep(1.0, 0.7, d);
  o = vec4(vColor * a, 0.0);
}`;

  /* ---- Gate ------------------------------------------------------------------------ */

  const gateVS = HEAD + `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUv;
layout(location = 3) in vec2 aMeta;
uniform mat4 uViewProj;
uniform float uRingAngle;
uniform float uChevShift[9];
uniform float uChevGlow[9];
out vec3 vWorld;
out vec3 vLocal;
out vec3 vNormal;
out vec2 vUv;
flat out float vPart;
flat out float vGlow;
void main() {
  vec3 p = aPos;
  vec3 n = aNormal;
  int part = int(aMeta.x + 0.5);
  int chevron = int(aMeta.y + 0.5);
  float glow = 0.0;
  if (part == 1) {
    float c = cos(uRingAngle), s = sin(uRingAngle);
    mat2 rot = mat2(c, s, -s, c);
    p.xy = rot * p.xy;
    n.xy = rot * n.xy;
  }
  if (part >= 2) {
    float a = 1.5707963 - float(chevron) * 0.6981317;
    vec2 outward = vec2(cos(a), sin(a));
    float shift = uChevShift[chevron];
    p.xy += outward * shift * (part == 3 ? -0.024 : 0.009);
    glow = uChevGlow[chevron];
  }
  vLocal = aPos;
  vWorld = p;
  vNormal = n;
  vUv = aUv;
  vPart = aMeta.x;
  vGlow = glow;
  gl_Position = uViewProj * vec4(p, 1.0);
}`;

  const gateFS = HEAD + NOISE + `
in vec3 vWorld;
in vec3 vLocal;
in vec3 vNormal;
in vec2 vUv;
flat in float vPart;
flat in float vGlow;
uniform vec3 uCamPos;
uniform sampler2D uGlyphs;
uniform vec4 uHorizonLight;
uniform float uChevGlow[9];
uniform vec3 uChevPos[9];
out vec4 o;

vec3 brdf(vec3 N, vec3 V, vec3 L, vec3 albedo, float rough, float metal) {
  vec3 H = normalize(L + V);
  float nl = max(dot(N, L), 0.0);
  float nv = max(dot(N, V), 0.001);
  float nh = max(dot(N, H), 0.0);
  float vh = max(dot(V, H), 0.0);
  float a2 = rough * rough * rough * rough;
  float dn = nh * nh * (a2 - 1.0) + 1.0;
  float D = a2 / (3.14159 * dn * dn);
  float k = (rough + 1.0) * (rough + 1.0) / 8.0;
  float G = (nl / (nl * (1.0 - k) + k)) * (nv / (nv * (1.0 - k) + k));
  vec3 F0 = mix(vec3(0.04), albedo, metal);
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - vh, 5.0);
  vec3 spec = D * G * F / (4.0 * nl * nv + 0.001);
  vec3 diff = albedo * (1.0 - metal) / 3.14159;
  return (diff + spec) * nl;
}

/* A made-up surrounding for the metal to reflect: dark space, one bright source, one cool one. */
vec3 environment(vec3 r) {
  vec3 c = mix(vec3(0.006, 0.008, 0.014), vec3(0.03, 0.045, 0.08), r.y * 0.5 + 0.5);
  c += vec3(1.0, 0.96, 0.9) * pow(max(dot(r, normalize(vec3(-0.55, 0.65, 0.52))), 0.0), 20.0) * 1.2;
  c += vec3(0.25, 0.4, 0.8) * pow(max(dot(r, normalize(vec3(0.8, -0.1, 0.35))), 0.0), 5.0) * 0.35;
  return c;
}

void main() {
  int part = int(vPart + 0.5);
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uCamPos - vWorld);
  float ang = atan(vLocal.y, vLocal.x);
  float rad = length(vLocal.xy);
  float wear = vnoise3(vLocal * 21.0) * 0.65 + vnoise3(vLocal * 57.0) * 0.35;

  vec3 albedo;
  float rough;
  float metal = 0.7;
  vec3 emissive = vec3(0.0);

  if (part == 0) {
    albedo = vec3(0.30, 0.32, 0.37);
    rough = 0.42;
    if (abs(N.z) > 0.9) {
      float seg = abs(fract(ang / 6.2831853 * 36.0 + 0.5) - 0.5);
      float groove = 1.0 - smoothstep(0.02, 0.06, seg);
      groove = max(groove, 1.0 - smoothstep(0.002, 0.005, abs(rad - 0.93)));
      albedo *= 1.0 - 0.7 * groove;
      rough += 0.25 * groove;
    }
  } else if (part == 1) {
    albedo = vec3(0.43, 0.44, 0.47);
    rough = 0.5;
    if (vUv.y >= 0.0) {
      float g = texture(uGlyphs, vUv).r;
      albedo *= mix(1.0, 0.10, g);
      rough = mix(rough, 0.85, g);
    }
  } else if (part == 2) {
    albedo = vec3(0.21, 0.22, 0.25);
    rough = 0.36;
  } else {
    albedo = vec3(0.30, 0.06, 0.025);
    rough = 0.25;
    metal = 0.1;
    emissive = vec3(1.0, 0.085, 0.006) * vGlow * 3.0;
  }
  albedo *= 0.62 + 0.7 * wear;
  rough = clamp(rough + (wear - 0.5) * 0.25, 0.12, 1.0);

  vec3 col = albedo * vec3(0.010, 0.014, 0.024);
  col += brdf(N, V, normalize(vec3(-0.55, 0.65, 0.52)), albedo, rough, metal) * vec3(1.0, 0.96, 0.9) * 2.4;
  col += brdf(N, V, normalize(vec3(0.8, -0.1, 0.35)), albedo, rough, metal) * vec3(0.3, 0.45, 0.9) * 1.0;

  vec3 F0 = mix(vec3(0.04), albedo, metal);
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - max(dot(N, V), 0.0), 5.0);
  col += environment(reflect(-V, N)) * F * (1.0 - rough * 0.6);

  /* The open wormhole lights the ring from inside. */
  if (uHorizonLight.w > 0.001) {
    vec3 toLight = uHorizonLight.xyz - vWorld;
    float d2 = dot(toLight, toLight);
    vec3 L = toLight * inversesqrt(d2);
    float wrap = max((dot(N, L) + 0.4) / 1.4, 0.0);
    vec3 lightColor = vec3(0.32, 0.62, 1.0) * uHorizonLight.w / (1.0 + d2 * 1.1);
    col += (albedo * 0.9 + 0.05) * lightColor * wrap;
    col += brdf(N, V, L, albedo, rough, metal) * lightColor * 1.5;
  }

  /* Each lit chevron throws a little orange onto the metal around it. */
  for (int i = 0; i < 9; i++) {
    float g = uChevGlow[i];
    if (g > 0.003) {
      vec3 toLight = uChevPos[i] - vWorld;
      float d2 = dot(toLight, toLight);
      vec3 L = toLight * inversesqrt(d2);
      float wrap = max(dot(N, L) * 0.6 + 0.4, 0.0);
      col += albedo * vec3(1.0, 0.3, 0.05) * g * wrap * 1.6 / (1.0 + d2 * 90.0);
    }
  }

  o = vec4(col + emissive, 1.0);
}`;

  /* ---- Event horizon --------------------------------------------------------------- */

  const horizonVS = HEAD + `
layout(location = 0) in vec2 aPos;
uniform mat4 uViewProj;
uniform float uRadius;
out vec2 vP;
out vec3 vWorld;
void main() {
  vP = aPos;
  vWorld = vec3(aPos * uRadius, 0.0);
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}`;

  const horizonFS = HEAD + NOISE + `
in vec2 vP;
in vec3 vWorld;
uniform float uTime;
uniform float uOpen;     /* 0..1, the pool spreading from the centre to the ring */
uniform float uRipple;   /* how agitated the surface is */
uniform float uSurge;    /* extra brightness around the splash */
uniform float uPicture;  /* 0..1, how far the picture has emerged */
uniform vec3 uCamPos;
uniform sampler2D uPictureTex;
uniform vec4 uCrop;      /* centre.xy and radius.xy of the circle to show, in texture space */
out vec4 o;

float height(vec2 p) {
  float r = length(p);
  vec2 q = p * 2.6;
  vec2 warp = vec2(vnoise(q * 1.1 + vec2(0.0, uTime * 0.45)), vnoise(q * 1.1 + vec2(5.2, -uTime * 0.4))) - 0.5;
  float h = fbm(q + warp * 1.4 + vec2(uTime * 0.12, -uTime * 0.09));
  h += 0.22 * vnoise(p * 13.0 + vec2(uTime * 1.3, uTime * 0.7));
  float rings = sin(r * 26.0 - uTime * 7.5) * exp(-r * 1.5);
  rings += 0.6 * sin(r * 15.0 + uTime * 4.0) * smoothstep(0.2, 1.0, r);
  return h + rings * (0.03 + 0.3 * uRipple);
}

/* Drifting webs of bright lines, like sunlight on the floor of a pool. */
float caustics(vec2 p) {
  vec2 w = p + 0.3 * (vec2(vnoise(p * 1.6 + vec2(uTime * 0.31, 0.0)), vnoise(p * 1.6 + vec2(4.0, -uTime * 0.27))) - 0.5);
  float a = 1.0 - abs(2.0 * vnoise(w * 3.1 + vec2(uTime * 0.22, uTime * 0.1)) - 1.0);
  float b = 1.0 - abs(2.0 * vnoise(w * 4.7 + vec2(8.0 - uTime * 0.18, uTime * 0.24)) - 1.0);
  return pow(a, 5.0) * 0.7 + pow(b, 5.0) * 0.5;
}

void main() {
  float r = length(vP);
  if (r > 1.0) discard;

  const float e = 0.012;
  float h = height(vP);
  vec2 grad = vec2(height(vP + vec2(e, 0.0)) - h, height(vP + vec2(0.0, e)) - h) / e;
  float calm = smoothstep(0.1, 0.9, uPicture);
  vec3 n = normalize(vec3(-grad * mix(0.16, 0.07, calm), 1.0));

  vec3 V = normalize(uCamPos - vWorld);
  float spec = pow(max(dot(n, normalize(normalize(vec3(-0.6, 0.75, 0.55)) + V)), 0.0), 90.0);
  float sheen = pow(max(dot(n, normalize(normalize(vec3(0.7, -0.4, 0.6)) + V)), 0.0), 40.0);
  float lines = caustics(vP * 1.5 + n.xy * 0.12);
  float rim = smoothstep(0.55, 1.0, r);

  vec3 water = mix(vec3(0.015, 0.13, 0.52), vec3(0.12, 0.50, 1.0), smoothstep(0.15, 1.0, h));
  water += vec3(0.5, 0.82, 1.0) * lines * 0.75;
  water += vec3(0.9, 0.97, 1.0) * (spec * 2.4 + sheen * 0.3);
  water += vec3(0.25, 0.6, 1.0) * rim * rim * rim * 0.9;
  water *= 1.0 + uSurge * 0.8;

  /* The picture: refracted through the ripples, dissolving in from the centre. */
  vec2 pp = vP + n.xy * mix(0.32, 0.014, calm);
  vec2 uv = uCrop.xy + vec2(pp.x, -pp.y) * uCrop.zw;
  vec3 picture = pow(texture(uPictureTex, uv).rgb, vec3(2.2));
  float field = r * 0.45 + fbm(vP * 2.2 + vec2(3.0, uTime * 0.05)) * 0.6;
  float reveal = smoothstep(field - 0.16, field + 0.16, uPicture * 1.35) * smoothstep(0.0, 0.04, uPicture);
  vec3 lit = picture * 1.03 + water * mix(0.25, 0.03, calm)
           + vec3(0.6, 0.85, 1.0) * (spec * 0.7 + sheen * 0.08 + lines * 0.03);
  vec3 col = mix(water, lit, reveal);
  col = mix(col, water * 1.2, smoothstep(0.84, 1.0, r) * 0.92);

  /* Opening: the pool spreads outward behind a white-hot front. */
  float front = uOpen * 1.2;
  float wobble = (vnoise(vP * 7.0 + uTime * 3.0) - 0.5) * 0.12;
  float alpha = 1.0 - smoothstep(front - 0.1, front, r + wobble);
  col += vec3(0.8, 0.93, 1.0) * smoothstep(front - 0.3, front, r + wobble) * (1.0 - uOpen) * 5.0;

  o = vec4(col * alpha, alpha);
}`;

  /* ---- Splash ---------------------------------------------------------------------- */

  /* The jet is a tube built in the vertex shader: wide where it leaves the pool, a column,
     then a bulging head. Noise that streams along it makes the surface boil. */
  const splashVS = HEAD + NOISE + `
layout(location = 0) in vec2 aUv;
uniform mat4 uViewProj;
uniform float uLength, uAge, uRetract;
out vec3 vWorld;
out vec3 vNormal;
out vec3 vFlow;
out float vU;

vec3 surface(float u, float v) {
  float ang = v * 6.2831853;
  float z = u * uLength;
  float flare = 0.42 * exp(-u * 8.0);
  float body = 0.31 - 0.03 * u;
  float head = 0.15 * exp(-pow((u - 0.78) / 0.17, 2.0));
  float s = smoothstep(0.78, 1.0, u);
  float cap = sqrt(max(1.0 - s * s, 0.0));
  float r = (body + head) * cap * mix(1.0, 0.5, uRetract * smoothstep(0.0, 0.5, u)) + flare;
  vec3 base = vec3(cos(ang) * r, sin(ang) * r, z);
  /* Push the surface outward: sideways along the column, forward over the rounded tip. */
  vec3 outward = normalize(vec3(cos(ang) * cap, sin(ang) * cap, s * 1.2 + 0.0001));
  vec3 np = base * 2.3 - vec3(0.0, 0.0, uAge * 2.4);
  float n = fbm3(np) - 0.47;
  float n2 = vnoise3(np * 3.1 + 5.0) - 0.5;
  float amp = smoothstep(0.02, 0.22, u) * (0.07 + 0.15 * u) * min(uLength / 0.8, 1.0);
  return base + outward * amp * (n * 2.3 + n2 * 0.8);
}

void main() {
  float u = aUv.x, v = aUv.y;
  float du = u > 0.985 ? -0.006 : 0.006;
  vec3 p = surface(u, v);
  vec3 tu = (surface(u + du, v) - p) * sign(du);
  vec3 tv = surface(u, v + 0.004) - p;
  vec3 n = cross(tv, tu);
  float l = length(n);
  vNormal = l > 1e-9 ? n / l : vec3(0.0, 0.0, 1.0);
  vWorld = p;
  vU = u;
  vFlow = p * 2.6 - vec3(0.0, 0.0, uAge * 3.0);
  gl_Position = uViewProj * vec4(p, 1.0);
}`;

  const splashFS = HEAD + NOISE + `
in vec3 vWorld;
in vec3 vNormal;
in vec3 vFlow;
in float vU;
uniform vec3 uCamPos;
uniform float uOpacity;
out vec4 o;

float detail(vec3 x) {
  return vnoise3(x) * 0.55 + vnoise3(x * 2.3 + 3.0) * 0.3 + vnoise3(x * 5.1 + 7.0) * 0.15;
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uCamPos - vWorld);

  /* Tilt the normal by the slope of a fine noise field: small waves the mesh is too coarse for. */
  vec3 q = vFlow * 2.4;
  const float e = 0.06;
  float d0 = detail(q);
  vec3 slope = vec3(detail(q + vec3(e, 0.0, 0.0)), detail(q + vec3(0.0, e, 0.0)), detail(q + vec3(0.0, 0.0, e))) - d0;
  slope /= e;
  slope -= N * dot(slope, N);
  N = normalize(N - slope * 0.2);

  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.0);
  float foam = smoothstep(0.5, 0.8, d0);

  vec3 col = mix(vec3(0.012, 0.10, 0.48), vec3(0.13, 0.50, 1.0), smoothstep(0.3, 0.72, fbm3(vFlow)));
  col = mix(col, vec3(0.62, 0.86, 1.0), foam * 0.55);
  col += vec3(0.7, 0.9, 1.0) * fresnel * 1.1;
  col += vec3(1.0) * pow(max(dot(N, normalize(normalize(vec3(-0.4, 0.6, 0.7)) + V)), 0.0), 60.0) * 2.0;
  col += vec3(0.8, 0.92, 1.0) * pow(max(dot(N, normalize(normalize(vec3(0.6, -0.3, 0.6)) + V)), 0.0), 30.0) * 0.5;
  col += vec3(0.4, 0.75, 1.0) * exp(-vU * 8.0) * 0.5;

  float alpha = smoothstep(0.0, 0.05, vU) * uOpacity;
  o = vec4(col * alpha, alpha);
}`;

  /* Spray droplets. Each one's whole flight is a function of its four random numbers and
     the splash's age: thrown out, slowed by drag, then sucked back toward the gate. */
  const sprayVS = HEAD + `
layout(location = 0) in vec4 aSeed;
uniform mat4 uViewProj;
uniform float uAge;
uniform float uPixelsPerUnit;
out float vAlpha;
out float vBright;
void main() {
  float t = uAge - aSeed.x * aSeed.x * 0.45;
  float life = 0.7 + aSeed.y * 0.9;
  float k = t / life;
  if (t < 0.0 || k >= 1.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 1.0;
    vAlpha = 0.0;
    vBright = 0.0;
    return;
  }
  float h1 = fract(aSeed.x * 91.7 + aSeed.w * 13.1);
  float h2 = fract(aSeed.y * 57.3 + aSeed.z * 7.7);
  float h3 = fract(aSeed.z * 33.1 + aSeed.x * 3.3);
  float ang = aSeed.z * 6.2831853 + t * (h3 - 0.5) * 2.0;
  float travel = (1.0 - exp(-3.2 * t)) / 3.2;
  float z = mix(1.4, 6.6, h1) * travel;
  float r = 0.08 + 0.42 * sqrt(aSeed.w) + mix(-0.1, 1.5, h2 * h2) * travel;
  float back = smoothstep(0.45, 1.0, k);
  z *= 1.0 - back * back * 0.9;
  r *= 1.0 - back * 0.35;
  gl_Position = uViewProj * vec4(cos(ang) * r, sin(ang) * r, z, 1.0);
  gl_PointSize = max(mix(0.010, 0.040, h3 * h3) * uPixelsPerUnit / gl_Position.w, 1.5);
  vAlpha = smoothstep(0.0, 0.08, k) * pow(1.0 - k, 0.7);
  vBright = mix(0.5, 2.0, h2);
}`;

  const sprayFS = HEAD + `
in float vAlpha;
in float vBright;
out vec4 o;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = smoothstep(1.0, 0.0, d);
  o = vec4(vec3(0.55, 0.8, 1.0) * (a * a * vAlpha * vBright), 0.0);
}`;

  /* ---- Post-processing ------------------------------------------------------------- */

  /* Bloom, going down: a wide 13-tap filter. The first pass also keeps only what is bright. */
  const downsampleFS = HEAD + `
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uThreshold;
out vec4 o;
vec3 tap(vec2 offset) {
  vec3 c = min(texture(uTex, vUv + offset * uTexel).rgb, vec3(24.0));
  if (uThreshold >= 0.0) {
    float b = max(c.r, max(c.g, c.b));
    float knee = 0.5;
    float soft = clamp(b - uThreshold + knee, 0.0, 2.0 * knee);
    soft = soft * soft / (4.0 * knee);
    c *= max(soft, b - uThreshold) / max(b, 1e-4);
  }
  return c;
}
void main() {
  vec3 c = tap(vec2(0.0)) * 0.125;
  c += (tap(vec2(-2.0, 2.0)) + tap(vec2(2.0, 2.0)) + tap(vec2(-2.0, -2.0)) + tap(vec2(2.0, -2.0))) * 0.03125;
  c += (tap(vec2(0.0, 2.0)) + tap(vec2(-2.0, 0.0)) + tap(vec2(2.0, 0.0)) + tap(vec2(0.0, -2.0))) * 0.0625;
  c += (tap(vec2(-1.0, 1.0)) + tap(vec2(1.0, 1.0)) + tap(vec2(-1.0, -1.0)) + tap(vec2(1.0, -1.0))) * 0.125;
  o = vec4(c, 1.0);
}`;

  /* Bloom, coming back up: a 3x3 tent, added onto the next larger level. */
  const upsampleFS = HEAD + `
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uTexel;
out vec4 o;
void main() {
  vec4 d = uTexel.xyxy * vec4(1.0, 1.0, -1.0, 0.0);
  vec3 c = texture(uTex, vUv - d.xy).rgb + texture(uTex, vUv - d.wy).rgb * 2.0 + texture(uTex, vUv - d.zy).rgb;
  c += texture(uTex, vUv + d.zw).rgb * 2.0 + texture(uTex, vUv).rgb * 4.0 + texture(uTex, vUv + d.xw).rgb * 2.0;
  c += texture(uTex, vUv + d.zy).rgb + texture(uTex, vUv + d.wy).rgb * 2.0 + texture(uTex, vUv + d.xy).rgb;
  o = vec4(c / 16.0, 1.0);
}`;

  /* Scene + bloom, a soft shoulder for the highlights, vignette, gamma and dither. The curve
     leaves everything below 0.7 untouched so the picture keeps its own colours. */
  const compositeFS = HEAD + `
in vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uBloomStrength, uFade, uFlash, uTime, uAspect;
out vec4 o;
float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  vec3 c = texture(uScene, vUv).rgb + texture(uBloom, vUv).rgb * uBloomStrength;
  c *= 1.0 + uFlash;
  const float a = 0.7;
  c = mix(c, a + (1.0 - a) * tanh((c - a) / (1.0 - a)), step(a, c));
  vec2 v = (vUv - 0.5) * vec2(min(uAspect, 1.6), 1.0);
  c *= mix(1.0, 0.45, smoothstep(0.35, 1.15, length(v)));
  c = pow(max(c, 0.0), vec3(1.0 / 2.2)) * uFade;
  c += (hash21(gl_FragCoord.xy + fract(uTime) * 61.0) - 0.5) / 255.0;
  o = vec4(c, 1.0);
}`;

  SG.shaders = {
    fullscreenVS, skyBakeFS, skyFS, starVS, starFS, gateVS, gateFS, horizonVS, horizonFS,
    splashVS, splashFS, sprayVS, sprayFS, downsampleFS, upsampleFS, compositeFS,
  };
})();

/* =====================================================================
   US Equity Heatmap — Clean Truecolor Terminal-Character Scenes
   GPU-accelerated 2-pass WebGL ASCII shaders (60fps)
   Scenes:
     * nyc   — Single continuous 270 Park Ave sunset shot synced to slot duration
     * coast — Real 1276x718 coastal headland & rolling turquoise surf video
     * cloud — Continuous non-repeating sunset cumulonimbus over locked ridge
     * beach — Natural sunlit aerial crescent bay with refracted Stokes waves
   ===================================================================== */
(() => {
'use strict';

// Classic terminal ASCII character set — sorted automatically by real rendered
// ink coverage at build time so gradients stay smooth with zero random dither.
const CHAR_POOL = " .'`^\",:;Il!i><~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$";

const VERT = `
  attribute vec2 aPos;
  varying vec2 vUv;
  void main() {
    vUv = aPos * 0.5 + 0.5;
    gl_Position = vec4(aPos, 0.0, 1.0);
  }
`;

// -----------------------------------------------------------------------
// Pass 1A: Live NYC 270 Park Ave drone video (smooth area-sampled cover fit)
// -----------------------------------------------------------------------
const FRAG_NYC = `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D uVideo;
  uniform vec2 uVidSize;
  uniform vec2 uVpRes;
  uniform vec2 uGridRes;

  void main() {
    vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
    float vidAspect = uVidSize.x / max(1.0, uVidSize.y);
    float vpAspect = uVpRes.x / max(1.0, uVpRes.y);
    vec2 scale = vpAspect > vidAspect
      ? vec2(1.0, vidAspect / vpAspect)
      : vec2(vpAspect / vidAspect, 1.0);
    vec2 p = vec2(0.5) + (uv - 0.5) * scale;

    // Single crisp bilinear sample + subtle native-pixel unsharp mask so
    // spires, 270 Park Ave diagrid beams, and glowing windows stay razor-sharp.
    vec2 px = 1.0 / max(vec2(1.0), uVidSize);
    vec2 pCl = clamp(p, 0.001, 0.999);
    vec3 c0 = texture2D(uVideo, pCl).rgb;
    vec3 blur = (
      texture2D(uVideo, clamp(p + vec2(-px.x, 0.0), 0.001, 0.999)).rgb +
      texture2D(uVideo, clamp(p + vec2( px.x, 0.0), 0.001, 0.999)).rgb +
      texture2D(uVideo, clamp(p + vec2(0.0, -px.y), 0.001, 0.999)).rgb +
      texture2D(uVideo, clamp(p + vec2(0.0,  px.y), 0.001, 0.999)).rgb
    ) * 0.25;
    vec3 c = clamp(c0 + (c0 - blur) * 0.55, 0.0, 1.0);

    // Keep the video's luminous lilac-to-tangerine sunset & crisp tower contrast,
    // lifting deep shadows just enough for clean glowing windows and facades.
    c = pow(c, vec3(0.84));
    float lum = dot(c, vec3(0.299, 0.587, 0.114));
    c = mix(vec3(lum), c, 1.16);
    gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
  }
`;

// -----------------------------------------------------------------------
// Pass 1B: Aerial tropical beach — natural, calm, film-graded colors
// -----------------------------------------------------------------------
const FRAG_BEACH = `
  precision highp float;
  varying vec2 vUv;
  uniform vec2 uVpRes;
  uniform vec2 uGridRes;
  uniform float uTime;

  float hash(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = rot * p * 2.03 + vec2(11.3, 5.7);
      a *= 0.5;
    }
    return v;
  }

  float caustics(vec2 p, float t) {
    vec2 q = p + vec2(sin(p.y * 1.6 + t * 0.45), cos(p.x * 1.5 - t * 0.35)) * 0.25;
    float n1 = 1.0 - abs(noise(q * 2.3 + vec2(t * 0.22, -t * 0.16)) * 2.0 - 1.0);
    float n2 = 1.0 - abs(noise(q * 3.1 - vec2(t * 0.18, t * 0.25) + 4.3) * 2.0 - 1.0);
    return pow(clamp(n1 * n2 * 1.25, 0.0, 1.0), 2.8);
  }

  float shoreX(float y, float aspect) {
    float s = 0.50 * aspect
      + 0.095 * aspect * sin(y * 3.4 - 0.5)
      - 0.065 * aspect * y
      + 0.025 * aspect * cos(y * 8.2 + 0.6)
      + 0.012 * aspect * sin(y * 15.0 - 1.2);
    float headland = exp(-pow((y - 0.14) / 0.11, 2.0)) * 0.125 * aspect;
    return s - headland;
  }

  float rockMask(vec2 wp, float aspect) {
    float hx = 0.44 * aspect;
    float d1 = length((wp - vec2(hx - 0.05 * aspect, 0.10)) * vec2(0.85, 1.9));
    float d2 = length((wp - vec2(hx + 0.01 * aspect, 0.16)) * vec2(1.1, 2.2));
    float d3 = length((wp - vec2(hx - 0.11 * aspect, 0.06)) * vec2(0.95, 1.8));
    float d4 = length((wp - vec2(0.55 * aspect, 0.90)) * vec2(1.15, 1.7));
    float n = fbm(wp * 11.0) * 0.075 + fbm(wp * 26.0 + 3.7) * 0.035 + noise(wp * 52.0) * 0.014;
    return max(max(0.105 - d1, 0.080 - d2), max(0.078 - d3, 0.062 - d4)) + n - 0.018;
  }

  float palmCrown(vec2 wp, vec2 center, float radius, float seed, float t) {
    vec2 rel = wp - center;
    float dist = length(rel);
    if (dist > radius * 1.15) return 0.0;
    float breeze = sin(t * 0.85 + seed * 3.1) * 0.06;
    float ang = atan(rel.y, rel.x) + seed + breeze;
    float u = clamp(dist / max(0.001, radius), 0.0, 1.2);
    float bend = u * 0.22 * sin(seed * 2.0);
    float fAng = (ang + bend) * 9.0;
    float frond = pow(max(0.0, cos(fAng) * 0.5 + 0.5), 1.45);
    float serration = 0.72 + 0.28 * sin(u * 38.0 + abs(sin(fAng)) * 4.0);
    float env = smoothstep(0.0, 0.12, u) * (1.0 - smoothstep(0.42, 1.0, u));
    float core = 1.0 - smoothstep(0.0, 0.18, u);
    return clamp(max(core * 0.9, frond * env * serration * 1.35), 0.0, 1.0);
  }

  vec3 evalWaves(vec2 wp, float dShore, float t) {
    float refBlend = 1.0 - smoothstep(0.0, 0.55, max(0.0, -dShore));
    float angShift = (1.0 - refBlend) * wp.y * 0.34;
    float warp = (fbm(vec2(wp.y * 2.6, t * 0.06)) - 0.5) * 0.055;
    float shoalDist = -(dShore + angShift + warp);
    float nonlinear = shoalDist + 0.22 * pow(clamp(shoalDist, 0.0, 1.5), 0.65);

    float ph1 = nonlinear * 18.5 + t * 1.45;
    float skew1 = ph1 - (0.35 + 0.42 * refBlend) * sin(ph1);
    float c1 = pow(clamp(0.5 + 0.5 * sin(skew1), 0.0, 1.0), 3.4);
    float crest1 = pow(clamp(0.5 + 0.5 * cos(skew1 + 0.5), 0.0, 1.0), 5.0);
    float height = c1 * (0.016 + 0.024 * refBlend);
    float sss = crest1 * refBlend * 0.48;

    float ph2 = (dShore * 13.0 + wp.y * 5.2) - t * 1.12 + sin(wp.x * 3.5) * 0.7;
    float c2 = pow(clamp(0.5 + 0.5 * sin(ph2), 0.0, 1.0), 2.4);
    height += c2 * 0.010;
    height += (fbm(wp * 16.0 + vec2(t * 0.40, -t * 0.16)) - 0.5) * 0.007;
    height += (noise(wp * 34.0 + vec2(t * 0.80, t * 0.20)) - 0.5) * 0.003;

    float bNoise = fbm(wp * 20.0 + vec2(-t * 0.26, t * 0.06));
    float lace = fbm(wp * 46.0 + vec2(t * 0.12, -t * 0.08));
    float shoalOnly = 1.0 - smoothstep(0.18, 0.56, max(0.0, -dShore));
    float outerZone = exp(-pow((dShore + 0.31) / 0.065, 2.0));
    float outerBreak = pow(clamp(c1, 0.0, 1.0), 2.2) * outerZone * smoothstep(0.38, 0.78, bNoise) * 0.86;
    float innerBreak = smoothstep(0.40, 0.86, c1 + 0.20 * (bNoise - 0.5)) * (1.0 - smoothstep(0.02, 0.28, max(0.0, -dShore)));
    float wake = pow(clamp(0.5 + 0.5 * sin(skew1 - 1.05), 0.0, 1.0), 3.4)
                 * smoothstep(0.40, 0.76, lace)
                 * (1.0 - smoothstep(0.0, 0.20, max(0.0, -dShore))) * 0.70;
    float whitecap = smoothstep(0.92, 0.996, c1 * 0.65 + c2 * 0.35 + bNoise * 0.22) * shoalOnly;
    float foam = clamp(outerBreak + innerBreak * 1.02 + wake + whitecap * 0.42, 0.0, 1.0);
    return vec3(height, foam, sss);
  }

  vec2 boatSDF(vec2 wp, vec2 pos, float ang) {
    vec2 r = wp - pos;
    float ca = cos(ang), sa = sin(ang);
    vec2 p = vec2(r.x * ca - r.y * sa, r.x * sa + r.y * ca);
    float taper = clamp(1.0 - abs(p.x) / 0.036, 0.0, 1.0);
    return vec2(max(abs(p.y) - 0.011 * pow(taper, 0.55), abs(p.x) - 0.036), p.x / 0.036);
  }

  void main() {
    vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
    float aspect = uVpRes.x / max(1.0, uVpRes.y);
    vec2 wp = vec2(uv.x * aspect, uv.y);
    float t = uTime + 12.0;

    vec3 sunDir = normalize(vec3(-0.48, 0.42, 0.76));
    vec3 sunCol = vec3(0.96, 0.94, 0.88);
    vec3 skyCol = vec3(0.32, 0.46, 0.58);
    vec2 shOff = vec2(0.028, 0.022);

    // Bright, sunlit, natural coastal palette (calm saturation, full dynamic range)
    vec3 deepSea    = vec3(0.08, 0.24, 0.40);
    vec3 midSea     = vec3(0.14, 0.41, 0.55);
    vec3 reefDark   = vec3(0.12, 0.30, 0.38);
    vec3 lagoonCol  = vec3(0.22, 0.59, 0.63);
    vec3 shallowCol = vec3(0.56, 0.81, 0.78);
    vec3 foamCol    = vec3(0.96, 0.97, 0.97);
    vec3 sandDry    = vec3(0.86, 0.80, 0.69);
    vec3 sandLight  = vec3(0.93, 0.88, 0.78);
    vec3 sandWet    = vec3(0.56, 0.49, 0.39);
    vec3 rockDark   = vec3(0.28, 0.26, 0.24);
    vec3 rockLit    = vec3(0.58, 0.54, 0.49);
    vec3 palmDark   = vec3(0.16, 0.32, 0.18);
    vec3 palmMid    = vec3(0.28, 0.48, 0.24);
    vec3 palmLit    = vec3(0.46, 0.64, 0.34);
    vec3 grassCol   = vec3(0.34, 0.46, 0.26);

    float cloudMul = 1.0 - smoothstep(0.48, 0.80, fbm(wp * 0.85 + vec2(t * 0.018, t * 0.011))) * 0.16;
    float sx = shoreX(uv.y, aspect);
    float dShore = wp.x - sx;

    float swCycle = fract(t * 0.15 + uv.y * 0.28 + (fbm(vec2(uv.y * 3.8, t * 0.04)) - 0.5) * 0.24);
    float swashU = swCycle < 0.34
      ? 1.0 - pow(1.0 - swCycle / 0.34, 2.2)
      : pow(max(0.0, 1.0 - (swCycle - 0.34) / 0.66), 1.45);
    float swashEdge = sx + swashU * (0.042 + 0.022 * (1.0 - abs(uv.y - 0.5))) * aspect;
    float dSwash = wp.x - swashEdge;

    float sGrain = fbm(wp * 16.0);
    float duneRidge = sin((wp.x * 13.0 - wp.y * 5.0) + fbm(wp * 2.5) * 3.6);
    vec3 sand = mix(sandDry, sandLight, sGrain * 0.52 + duneRidge * 0.18 + 0.14);
    sand *= (0.93 + 0.07 * duneRidge + (noise(wp * 65.0) - 0.5) * 0.05);

    float highWater = sx + 0.072 * aspect + 0.016 * aspect * fbm(vec2(uv.y * 8.0, 1.7));
    float wetMask = 1.0 - smoothstep(swashEdge - 0.005, highWater + 0.024 * aspect, wp.x);
    sand = mix(sand, sandWet, wetMask * 0.78);
    float wrack = exp(-pow((wp.x - highWater) / (0.004 * aspect), 2.0)) * smoothstep(0.45, 0.78, fbm(wp * 22.0));
    sand = mix(sand, sandWet * 0.68, wrack * 0.45);

    float vegLine = sx + (0.28 + 0.06 * sin(uv.y * 3.8 + 0.9) + 0.05 * fbm(wp * 4.0)) * aspect;
    float vegMask = smoothstep(vegLine - 0.04 * aspect, vegLine + 0.05 * aspect, wp.x);
    sand = mix(sand, mix(grassCol * 0.85, palmMid, fbm(wp * 12.0)), vegMask * (0.45 + 0.55 * smoothstep(0.32, 0.68, fbm(wp * 14.0))));

    float bwY = 0.56 + 0.04 * sin((wp.x - sx) * 8.5);
    if (wp.x > sx + 0.21 * aspect && abs(wp.y - bwY) < 0.017) {
      float plank = 0.84 + 0.16 * step(0.18, fract(wp.x * 160.0));
      sand = mix(vec3(0.52, 0.44, 0.36), vec3(0.62, 0.54, 0.44), noise(wp * 32.0)) * plank;
    }

    vec3 col = sand;
    if (dSwash < 0.0) {
      float sandbar = (fbm(wp * 2.0 + vec2(4.2, 1.8)) - 0.5) * 0.18;
      float reefPatch = smoothstep(0.56, 0.78, fbm(wp * 3.8 + vec2(1.1, 3.4)))
                        * smoothstep(0.06, 0.24, -dSwash) * (1.0 - smoothstep(0.42, 0.78, -dSwash));
      float depth = clamp((-dSwash / aspect) * 1.95 + sandbar * smoothstep(0.0, 0.3, -dSwash), 0.0, 1.0);
      vec3 water = depth < 0.18 ? mix(sandWet * 0.94, shallowCol, smoothstep(0.0, 0.18, depth))
        : depth < 0.46 ? mix(shallowCol, lagoonCol, (depth - 0.18) / 0.28)
        : depth < 0.78 ? mix(lagoonCol, midSea, (depth - 0.46) / 0.32)
        : mix(midSea, deepSea, (depth - 0.78) / 0.22);
      water = mix(water, reefDark, reefPatch * 0.50);
      water += shallowCol * caustics(wp * 6.0, t) * (1.0 - smoothstep(0.02, 0.46, depth)) * 0.22;

      vec3 wv = evalWaves(wp, dSwash, t);
      float eps = 0.003;
      float hX = evalWaves(wp + vec2(eps, 0.0), dSwash + eps, t).x;
      float hY = evalWaves(wp + vec2(0.0, eps), dSwash, t).x;
      vec3 N = normalize(vec3((wv.x - hX) / eps * 0.58, (wv.x - hY) / eps * 0.58, 1.0));
      vec3 H = normalize(sunDir + vec3(0.0, 0.0, 1.0));
      float diff = max(dot(N, sunDir), 0.0);
      float spec = pow(max(dot(N, H), 0.0), 48.0);
      float fresnel = pow(1.0 - max(N.z, 0.0), 3.0);
      water *= (0.84 + 0.24 * diff);
      water = mix(water, skyCol, clamp(fresnel * 0.38, 0.0, 0.32));
      water += sunCol * spec * 0.48 + lagoonCol * wv.z * 0.24;

      float bubble = fbm(wp * 46.0 + vec2(t * 0.16, -t * 0.11));
      float lipFoam = exp(-pow(dSwash / (0.011 * aspect), 2.0)) * (0.55 + 0.45 * bubble) * (swCycle < 0.38 ? 0.92 : 0.45);
      float swashLace = exp(dSwash * 10.5) * smoothstep(0.44, 0.76, bubble) * 0.68;
      float foamTotal = clamp(wv.y + lipFoam + swashLace, 0.0, 1.0);
      col = mix(water, mix(shallowCol, foamCol, 0.65 + 0.25 * diff), smoothstep(0.20, 0.85, foamTotal));
      if (dShore > 0.0) {
        col = mix(sand, col, clamp(smoothstep(0.0, 0.048 * aspect, -dSwash) * 0.68 + foamTotal * 0.85, 0.0, 1.0));
      }
      vec2 cellCoord = floor(uv * uGridRes);
      float gHash = hash(cellCoord * 1.17 + vec2(floor(t * 2.0) * 17.3, floor(t * 1.5) * 31.1));
      float glint = step(0.9968, gHash) * (0.5 + 0.5 * sin(t * 5.5 + gHash * 80.0))
                    * smoothstep(0.03, 0.35, spec + wv.x * 7.0) * (1.0 - foamTotal);
      col += sunCol * glint * 0.35;
    } else {
      float lace = exp(-dSwash * 58.0) * smoothstep(0.52, 0.80, fbm(wp * 32.0 + vec2(t * 0.05, 0.0)));
      col = mix(sand, foamCol, lace * 0.34);
    }

    vec2 boatPos = vec2(0.24 * aspect + sin(t * 0.35) * 0.004, 0.48 + cos(t * 0.28) * 0.005);
    float boatAng = -0.35 + sin(t * 0.45) * 0.04;
    if (boatSDF(wp - shOff * 0.75, boatPos, boatAng).x < 0.0 && dSwash < 0.0) col *= 0.72;
    vec2 bD = boatSDF(wp, boatPos, boatAng);
    if (bD.x < 0.0) col = bD.x < -0.004 ? vec3(0.64, 0.51, 0.39) : vec3(0.88, 0.89, 0.89);

    float rk = rockMask(wp, aspect);
    if (rk > -0.025 && rk <= 0.0 && dShore < 0.06 * aspect) {
      float splash = (1.0 - smoothstep(-0.025, 0.0, rk)) * (0.45 + 0.55 * sin(t * 2.1 + fbm(wp * 20.0) * 6.0));
      col = mix(col, foamCol, clamp(splash * smoothstep(0.36, 0.78, fbm(wp * 34.0 - vec2(t * 0.4, 0.0))) * 0.78, 0.0, 0.72));
    }
    if (rk > 0.0) {
      float hR = clamp(rk * 12.0, 0.0, 1.0);
      float strata = fbm(wp * 28.0 + vec2(hR * 3.0, -hR * 2.0));
      vec3 rN = normalize(vec3((rk - rockMask(wp + vec2(0.004, 0.0), aspect)) * 42.0, (rk - rockMask(wp + vec2(0.0, 0.004), aspect)) * 42.0, 1.0));
      float rDiff = clamp(dot(rN, sunDir), 0.28, 1.0);
      vec3 rCol = mix(rockDark, rockLit, hR * 0.55 + strata * 0.45) * (0.74 + 0.42 * rDiff);
      float pool = smoothstep(0.62, 0.78, fbm(wp * 22.0)) * smoothstep(0.08, 0.45, hR) * (1.0 - smoothstep(0.55, 0.9, hR));
      col = mix(rCol, shallowCol * 0.85, pool * 0.38);
    }

    for (int i = 0; i < 6; i++) {
      float fi = float(i);
      float uy = 0.25 + fi * 0.088 + (i >= 3 ? 0.07 : 0.0);
      float ux = shoreX(uy, aspect) + (0.145 + 0.024 * sin(fi * 2.1)) * aspect;
      vec2 uPos = vec2(ux, uy);
      float uRad = 0.017 * aspect;
      if (length(wp - (uPos + shOff * 0.36)) < uRad * 0.96) col *= 0.74;
      vec2 ur = wp - uPos;
      float ud = length(ur);
      if (ud < uRad) {
        float stripe = step(0.0, sin((atan(ur.y, ur.x) + fi * 0.8) * 4.0));
        vec3 baseA = (i == 1 || i == 4) ? vec3(0.34, 0.52, 0.66) : vec3(0.68, 0.42, 0.35);
        col = mix(vec3(0.86, 0.83, 0.76), baseA, stripe) * (0.82 + 0.18 * (1.0 - ud / uRad) + clamp(dot(normalize(vec3(-ur, uRad)), sunDir), 0.0, 0.22));
      }
    }

    for (int i = 0; i < 8; i++) {
      float fi = float(i);
      float py = 0.06 + fi * 0.125 + 0.02 * sin(fi * 3.7);
      float px = shoreX(py, aspect) + (0.285 + 0.055 * cos(fi * 2.4)) * aspect + ((i == 2 || i == 5) ? 0.065 * aspect : 0.0);
      float pr = (0.065 + 0.018 * sin(fi * 1.9)) * aspect;
      col *= (1.0 - palmCrown(wp - shOff, vec2(px, py), pr, fi * 1.73, t) * 0.24);
      float pm = palmCrown(wp, vec2(px, py), pr, fi * 1.73, t);
      if (pm > 0.08) {
        float sunHit = clamp(dot(normalize(vec2(px, py) - wp + vec2(0.001)), -sunDir.xy) * 0.5 + 0.5, 0.0, 1.0);
        col = mix(col, mix(mix(palmDark, palmMid, pm * 0.85), palmLit, sunHit * pm * 0.55), smoothstep(0.08, 0.38, pm));
      }
    }

    // Gentle natural saturation while keeping full sunlit highlights and bright foam
    col *= cloudMul;
    float l = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(vec3(l), col, 0.88);
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
`;

// Shared crisp Catmull-Rom upscaler + animated sunset-cloud cinemagraph shader
const CLOUD_GLSL = `
  vec3 catmullRom(sampler2D tex, vec2 uv, vec2 size) {
    vec2 inv = 1.0 / max(vec2(1.0), size);
    vec2 pos = uv * size - 0.5;
    vec2 f = fract(pos);
    vec2 base = floor(pos);
    vec2 f2 = f * f;
    vec2 f3 = f2 * f;
    vec2 w0 = -0.5 * f + f2 - 0.5 * f3;
    vec2 w1 = 1.0 - 2.5 * f2 + 1.5 * f3;
    vec2 w2 = 0.5 * f + 2.0 * f2 - 1.5 * f3;
    vec2 w3 = -0.5 * f2 + 0.5 * f3;
    vec3 sum = vec3(0.0);
    vec3 nMin = vec3(1.0);
    vec3 nMax = vec3(0.0);
    for (int j = -1; j <= 2; j++) {
      float wy = j == -1 ? w0.y : (j == 0 ? w1.y : (j == 1 ? w2.y : w3.y));
      for (int i = -1; i <= 2; i++) {
        float wx = i == -1 ? w0.x : (i == 0 ? w1.x : (i == 1 ? w2.x : w3.x));
        vec2 tUv = clamp((base + vec2(float(i), float(j)) + 0.5) * inv, 0.001, 0.999);
        vec3 s = texture2D(tex, tUv).rgb;
        sum += s * (wx * wy);
        if (i >= 0 && i <= 1 && j >= 0 && j <= 1) {
          nMin = min(nMin, s);
          nMax = max(nMax, s);
        }
      }
    }
    return clamp(sum, nMin, nMax);
  }

  float cHash(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }

  float cNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(cHash(i), cHash(i + vec2(1.0, 0.0)), f.x),
      mix(cHash(i + vec2(0.0, 1.0)), cHash(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  float cFbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      v += a * cNoise(p);
      p = rot * p * 2.02 + vec2(9.2, 4.7);
      a *= 0.5;
    }
    return v;
  }

  // Smooth billowing dome fBm (plump rounded cumulonimbus turrets, zero marbling)
  float cBillow(vec2 p) {
    float v = 0.0;
    float a = 0.56;
    float norm = 0.0;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      float n = cNoise(p);
      float dome = 1.0 - abs(n * 2.0 - 1.0);
      v += a * smoothstep(0.0, 1.0, dome);
      norm += a;
      p = rot * p * 2.04 + vec2(7.3, 13.1);
      a *= 0.48;
    }
    return v / max(0.001, norm);
  }

  // Continuous, NON-REPEATING slow cumulonimbus expansion (zero dual-phase reset,
  // zero ghosted double-crests): the crisp 1920x1080 photo stays razor-sharp
  // while endless domain-warped 3D cauliflower domes slowly open, swell, and roll
  // upward/outward from the glowing central core forever. Mountains stay locked.
  vec3 evalCloud(sampler2D img, sampler2D msk, vec2 imgSize, vec2 vpRes, vec2 screenUv, float t) {
    float imgAspect = imgSize.x / max(1.0, imgSize.y);
    float vpAspect = vpRes.x / max(1.0, vpRes.y);
    vec2 baseScale = vpAspect > imgAspect
      ? vec2(1.0, imgAspect / vpAspect)
      : vec2(vpAspect / imgAspect, 1.0);
    // Very slow, calm majestic push anchored near the mountain horizon (zero snap)
    float zoom = 1.028 + 0.024 * (0.5 - 0.5 * cos(t * 0.055));
    vec2 anchor = vec2(0.5, 0.84);
    vec2 p = anchor + (screenUv - anchor) * (baseScale / zoom);
    p = clamp(p, 0.002, 0.998);

    float cm = texture2D(msk, p).r;
    vec3 col;
    if (cm > 0.004) {
      vec2 core = vec2(0.55, 0.64);
      vec2 rel = p - core;
      float coreDist = length(vec2(rel.x * 0.82, rel.y * 1.15));
      // Radial-outward + upward fountain direction fanning like a supercell anvil
      vec2 expandDir = normalize(vec2(rel.x * 0.90, rel.y - 0.22) + vec2(0.0, -0.02));
      float ridgeSafe = smoothstep(0.0, 0.90, cm);

      // Slow, gentle non-repeating organic interior ripple on the photo itself
      // (single crisp sample — ZERO crossfade ghosting or loop reset!)
      vec2 subtleWarp = vec2(
        cFbm(p * vec2(3.0, 2.4) - expandDir * (t * 0.032)) - 0.5,
        cFbm(p * vec2(3.0, 2.4) - expandDir * (t * 0.028) + vec2(4.7, 2.1)) - 0.5
      ) * 0.011 * ridgeSafe * (0.35 + 0.65 * smoothstep(0.08, 0.45, coreDist));
      vec2 uvImg = clamp(p + subtleWarp, 0.002, 0.998);
      // Guarantee dark mountain ridge pixels never bleed upward into the cloud base
      uvImg = mix(p, uvImg, smoothstep(0.25, 0.85, texture2D(msk, uvImg).r));
      col = catmullRom(img, uvImg, imgSize);

      // Strictly mask volumetric boiling domes to the fiery cumulonimbus body
      float warmth = smoothstep(0.14, 0.36, col.r - col.b * 0.85) * smoothstep(0.24, 0.48, col.r);
      float cloudBody = warmth * smoothstep(0.08, 0.72, cm);

      if (cloudBody > 0.01) {
        // Endless non-repeating 3D cauliflower domes expanding smoothly out & up
        vec2 sc = vec2(3.9, 2.9);
        vec2 drift1 = expandDir * (t * 0.088);
        vec2 drift2 = expandDir * (t * 0.052) + vec2(-t * 0.018, t * 0.014);
        vec2 curl = vec2(
          cFbm(p * 2.8 - drift2 * 0.55) - 0.5,
          cFbm(p * 2.8 - drift2 * 0.55 + vec2(5.1, 1.9)) - 0.5
        ) * 0.42;

        vec2 q = p * sc - drift1 + curl;
        vec2 qSoft = p * (sc * 1.95) - drift2 * 1.35 + curl * 0.6;
        float h0 = cBillow(q);
        float eps = 0.007;
        float hx = cBillow(q + vec2(eps * sc.x, 0.0));
        float hy = cBillow(q + vec2(0.0, eps * sc.y));
        float hSoft = cBillow(qSoft);

        float slopeScale = 8.4;
        vec3 N = normalize(vec3((h0 - hx) * slopeScale, (h0 - hy) * slopeScale, 1.0));
        vec3 sunDir = normalize(vec3(0.30, -0.78, 0.54));
        float diff = clamp(dot(N, sunDir), 0.0, 1.0);
        float underSide = clamp(dot(N, vec3(-0.20, 0.86, 0.28)), 0.0, 1.0);

        float lumBase = dot(col, vec3(0.299, 0.587, 0.114));
        // Plump backlit volumetric folds & sunlit amber-gold crest highlights
        float creaseAO = mix(0.70, 1.15, smoothstep(0.18, 0.84, h0 * 0.78 + hSoft * 0.22));
        float coreRift = exp(-pow(coreDist / 0.36, 2.0)) * smoothstep(0.40, 0.86, h0 * 0.7 + hSoft * 0.3);
        vec3 rimCol = mix(vec3(1.0, 0.46, 0.12), vec3(1.0, 0.82, 0.42), smoothstep(0.35, 0.85, lumBase));
        vec3 shadeCol = vec3(0.34, 0.09, 0.03);

        vec3 sculpted = col * creaseAO;
        sculpted = mix(sculpted, shadeCol * max(0.35, lumBase * 1.10), underSide * (1.0 - h0 * 0.5) * 0.36);
        sculpted += rimCol * (pow(diff, 2.2) * (0.24 + 0.24 * lumBase) + coreRift * 0.22);
        sculpted *= (0.94 + 0.12 * hSoft);

        col = mix(col, sculpted, cloudBody * 0.58);
      }

      // Silky high-altitude cirrus drifting slowly rightward forever across blue sky
      float skyOnly = smoothstep(0.0, 0.25, col.b - col.r * 0.85) * (1.0 - smoothstep(0.18, 0.48, p.y));
      if (skyOnly > 0.01) {
        float wisp = cFbm(vec2(p.x * 3.0 - t * 0.010, p.y * 7.2 + 1.3));
        col = mix(col, vec3(0.78, 0.70, 0.60), smoothstep(0.48, 0.82, wisp) * skyOnly * 0.15);
      }
    } else {
      col = catmullRom(img, p, imgSize);
      // Calm twinkling distant valley city lights
      float lumV = dot(col, vec3(0.299, 0.587, 0.114));
      if (p.y > 0.88 && lumV > 0.11) {
        float h = cHash(floor(p * imgSize * 0.3));
        if (h > 0.72) {
          col *= 0.88 + 0.26 * (0.5 + 0.5 * sin(t * (1.6 + h * 2.0) + h * 40.0));
        }
      }
    }

    // Crisp luminous golden glow against clean deep twilight navy
    return clamp(pow(clamp(col, 0.0, 1.0), vec3(0.84)), 0.0, 1.0);
  }
`;

// Pass 1C: Animated sunset cloud into FBO for coherent per-cell ASCII glyph selection
const FRAG_CLOUD = `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D uCloudImg;
  uniform sampler2D uCloudMask;
  uniform vec2 uCloudSize;
  uniform vec2 uVpRes;
  uniform float uTime;
  ${CLOUD_GLSL}
  void main() {
    vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
    gl_FragColor = vec4(evalCloud(uCloudImg, uCloudMask, uCloudSize, uVpRes, uv, uTime), 1.0);
  }
`;

// -----------------------------------------------------------------------
// Pass 2: Native 1:1 pixel-sharp truecolor monospace ASCII composite
// Modes: 0 = classic cell-shaded (beach), 1 = hybrid crisp NYC video, 2 = hybrid cloud
// -----------------------------------------------------------------------
const FRAG_ASCII = `
  precision highp float;
  uniform sampler2D uScene;
  uniform sampler2D uAtlas;
  uniform sampler2D uVideo;
  uniform vec2 uVidSize;
  uniform sampler2D uCloudImg;
  uniform sampler2D uCloudMask;
  uniform vec2 uCloudSize;
  uniform float uVidGamma;
  uniform float uVidSat;
  uniform float uTime;
  uniform float uFullResMode;
  uniform vec2 uRes;
  uniform vec2 uCell;
  uniform vec2 uGridRes;
  uniform float uGlyphCount;
  uniform float uBgTint;
  uniform float uFgBase;
  uniform float uFgLumBoost;

  ${CLOUD_GLSL}

  vec3 sampleCrispVideo(vec2 screenUv) {
    float vidAspect = uVidSize.x / max(1.0, uVidSize.y);
    float vpAspect = uRes.x / max(1.0, uRes.y);
    vec2 scale = vpAspect > vidAspect
      ? vec2(1.0, vidAspect / vpAspect)
      : vec2(vpAspect / vidAspect, 1.0);
    vec2 p = vec2(0.5) + (screenUv - 0.5) * scale;
    vec2 px = 1.0 / max(vec2(1.0), uVidSize);
    vec3 c0 = catmullRom(uVideo, p, uVidSize);
    vec3 nL = texture2D(uVideo, clamp(p + vec2(-px.x, 0.0), 0.001, 0.999)).rgb;
    vec3 nR = texture2D(uVideo, clamp(p + vec2( px.x, 0.0), 0.001, 0.999)).rgb;
    vec3 nU = texture2D(uVideo, clamp(p + vec2(0.0, -px.y), 0.001, 0.999)).rgb;
    vec3 nD = texture2D(uVideo, clamp(p + vec2(0.0,  px.y), 0.001, 0.999)).rgb;
    vec3 blur = (nL + nR + nU + nD) * 0.25;
    vec3 cMin = min(c0, min(min(nL, nR), min(nU, nD)));
    vec3 cMax = max(c0, max(max(nL, nR), max(nU, nD)));
    vec3 c = clamp(c0 + (c0 - blur) * 0.45, cMin, cMax);
    c = pow(clamp(c, 0.0, 1.0), vec3(uVidGamma));
    float l = dot(c, vec3(0.299, 0.587, 0.114));
    return clamp(mix(vec3(l), c, uVidSat), 0.0, 1.0);
  }

  void main() {
    vec2 frag = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
    vec2 cellCoord = floor(frag / uCell);
    vec2 cellLocal = clamp((frag - cellCoord * uCell) / uCell, 0.0, 0.9999);
    vec2 cellUV = (cellCoord + 0.5) / uGridRes;

    vec3 cellCol = texture2D(uScene, vec2(cellUV.x, 1.0 - cellUV.y)).rgb;
    float lum = dot(cellCol, vec3(0.299, 0.587, 0.114));

    // Coherent luminance-to-glyph mapping per cell (zero random dither noise)
    float gIdx = lum < 0.025
      ? 0.0
      : clamp(1.0 + floor(pow(lum, 0.80) * (uGlyphCount - 1.001)), 1.0, uGlyphCount - 1.0);
    float au = (gIdx + cellLocal.x) / uGlyphCount;
    float mask = texture2D(uAtlas, vec2(au, cellLocal.y)).r;

    vec3 col = uFullResMode > 1.5
      ? evalCloud(uCloudImg, uCloudMask, uCloudSize, uRes, frag / uRes, uTime)
      : (uFullResMode > 0.5 ? sampleCrispVideo(frag / uRes) : cellCol);
    vec3 bg = col * uBgTint;
    vec3 fg = clamp(col * (uFgBase + uFgLumBoost * lum), 0.0, 1.0);
    gl_FragColor = vec4(mix(bg, fg, mask), 1.0);
  }
`;

function createEngine(canvas) {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, powerPreference: 'high-performance' });
  if (!gl) return null;

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  function link(fragSrc) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fragSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }

  let pNyc, pCloud, pBeach, pAscii;
  try {
    pNyc = link(FRAG_NYC);
    pCloud = link(FRAG_CLOUD);
    pBeach = link(FRAG_BEACH);
    pAscii = link(FRAG_ASCII);
  } catch (err) {
    console.error('Terminal scene shader error:', err);
    return null;
  }

  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  function bindQuad(prog) {
    gl.useProgram(prog);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  }

  // Native 1:1 physical-pixel glyph atlases cached per (gw, gh) so switching
  // between high-res NYC (5x7) and classic beach (6x9) is instant and razor-sharp.
  const atlasCache = new Map();
  let glyphCount = CHAR_POOL.length;
  function getAtlas(gw, gh) {
    const key = `${gw}x${gh}`;
    const hit = atlasCache.get(key);
    if (hit) {
      glyphCount = hit.count;
      return hit.tex;
    }
    const tmp = document.createElement('canvas');
    tmp.width = gw;
    tmp.height = gh;
    const tctx = tmp.getContext('2d', { willReadFrequently: true });
    const fontPx = Math.max(6, Math.round(gh * 0.90));
    tctx.font = `700 ${fontPx}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    tctx.textAlign = 'center';
    tctx.textBaseline = 'middle';

    // Measure actual ink density per glyph and sort ascending so smooth
    // skies & water render cleanly without patchy density jumps.
    const scored = [];
    for (let i = 0; i < CHAR_POOL.length; i++) {
      const ch = CHAR_POOL[i];
      tctx.fillStyle = '#000';
      tctx.fillRect(0, 0, gw, gh);
      tctx.fillStyle = '#fff';
      tctx.fillText(ch, gw * 0.5, gh * 0.54);
      const data = tctx.getImageData(0, 0, gw, gh).data;
      let sum = 0;
      for (let k = 0; k < data.length; k += 4) sum += data[k];
      scored.push({ ch, sum });
    }
    scored.sort((a, b) => a.sum - b.sum);
    const count = scored.length;

    const ac = document.createElement('canvas');
    ac.width = gw * count;
    ac.height = gh;
    const actx = ac.getContext('2d');
    actx.fillStyle = '#000';
    actx.fillRect(0, 0, ac.width, ac.height);
    actx.fillStyle = '#fff';
    actx.font = `700 ${fontPx}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    actx.textAlign = 'center';
    actx.textBaseline = 'middle';
    for (let i = 0; i < count; i++) {
      actx.fillText(scored[i].ch, i * gw + gw * 0.5, gh * 0.54);
    }

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, ac);
    atlasCache.set(key, { tex, count });
    glyphCount = count;
    return tex;
  }

  const fbo = gl.createFramebuffer();
  const fboTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, fboTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  let fboW = 0, fboH = 0;

  function ensureFbo(w, h) {
    if (w === fboW && h === fboH) return;
    fboW = w; fboH = h;
    gl.bindTexture(gl.TEXTURE_2D, fboTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, fboW, fboH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fboTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  function makeFallbackTex(filter) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  function makeVideoSlot(src, lockedRate, defaultW, defaultH) {
    const vid = document.createElement('video');
    vid.src = src;
    vid.muted = true;
    vid.loop = false;
    vid.playsInline = true;
    vid.autoplay = false;
    vid.preload = 'auto';
    const tex = makeFallbackTex(gl.LINEAR);
    const slot = {
      vid, tex, ready: false, lastTime: -1, desiredDurMs: 12800, locked: false,
      w: () => vid.videoWidth || defaultW,
      h: () => vid.videoHeight || defaultH,
      applyTiming(restart) {
        vid.loop = slot.locked;
        if (vid.duration && Number.isFinite(vid.duration) && vid.duration > 0.5) {
          vid.playbackRate = slot.locked
            ? lockedRate
            : Math.max(0.2, Math.min(2.0, vid.duration / (slot.desiredDurMs / 1000)));
        }
        if (restart) {
          try { vid.currentTime = 0; } catch (_) {}
          slot.lastTime = -1;
        }
      },
      uploadIfNew() {
        if (vid.currentTime !== slot.lastTime) {
          slot.lastTime = vid.currentTime;
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, vid);
        }
      },
    };
    vid.addEventListener('loadedmetadata', () => slot.applyTiming(false));
    vid.addEventListener('loadeddata', () => {
      slot.ready = true;
      slot.applyTiming(false);
    });
    vid.load();
    return slot;
  }

  // Forward-only slow-motion 270 Park Ave sunset shot & real coastal surf video
  const videos = {
    nyc: makeVideoSlot('scenes/jpmorgan-nyc.mp4', 0.85, 1276, 720),
    coast: makeVideoSlot('scenes/coastal-waves.mp4', 0.45, 1276, 718),
  };

  // Animated sunset cumulonimbus image + feathered mountain-ridge mask
  const cloudTex = makeFallbackTex(gl.LINEAR);
  const cloudMaskTex = makeFallbackTex(gl.LINEAR);
  let cloudImgReady = false, cloudMaskReady = false;
  let cloudW = 1920, cloudH = 1080;
  const cloudImg = new Image();
  cloudImg.onload = () => {
    cloudW = cloudImg.naturalWidth || 1920;
    cloudH = cloudImg.naturalHeight || 1080;
    gl.bindTexture(gl.TEXTURE_2D, cloudTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cloudImg);
    cloudImgReady = true;
  };
  cloudImg.src = 'scenes/sunset-cloud.jpg';
  const cloudMaskImg = new Image();
  cloudMaskImg.onload = () => {
    gl.bindTexture(gl.TEXTURE_2D, cloudMaskTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cloudMaskImg);
    cloudMaskReady = true;
  };
  cloudMaskImg.src = 'scenes/sunset-cloud-mask.png';

  const uNyc = {
    video: gl.getUniformLocation(pNyc, 'uVideo'),
    vidSize: gl.getUniformLocation(pNyc, 'uVidSize'),
    vpRes: gl.getUniformLocation(pNyc, 'uVpRes'),
    gridRes: gl.getUniformLocation(pNyc, 'uGridRes'),
  };
  const uCloud = {
    img: gl.getUniformLocation(pCloud, 'uCloudImg'),
    mask: gl.getUniformLocation(pCloud, 'uCloudMask'),
    size: gl.getUniformLocation(pCloud, 'uCloudSize'),
    vpRes: gl.getUniformLocation(pCloud, 'uVpRes'),
    time: gl.getUniformLocation(pCloud, 'uTime'),
  };
  const uBeach = {
    vpRes: gl.getUniformLocation(pBeach, 'uVpRes'),
    gridRes: gl.getUniformLocation(pBeach, 'uGridRes'),
    time: gl.getUniformLocation(pBeach, 'uTime'),
  };
  const uAscii = {
    scene: gl.getUniformLocation(pAscii, 'uScene'),
    atlas: gl.getUniformLocation(pAscii, 'uAtlas'),
    video: gl.getUniformLocation(pAscii, 'uVideo'),
    vidSize: gl.getUniformLocation(pAscii, 'uVidSize'),
    vidGamma: gl.getUniformLocation(pAscii, 'uVidGamma'),
    vidSat: gl.getUniformLocation(pAscii, 'uVidSat'),
    cloudImg: gl.getUniformLocation(pAscii, 'uCloudImg'),
    cloudMask: gl.getUniformLocation(pAscii, 'uCloudMask'),
    cloudSize: gl.getUniformLocation(pAscii, 'uCloudSize'),
    time: gl.getUniformLocation(pAscii, 'uTime'),
    fullResMode: gl.getUniformLocation(pAscii, 'uFullResMode'),
    res: gl.getUniformLocation(pAscii, 'uRes'),
    cell: gl.getUniformLocation(pAscii, 'uCell'),
    gridRes: gl.getUniformLocation(pAscii, 'uGridRes'),
    glyphCount: gl.getUniformLocation(pAscii, 'uGlyphCount'),
    bgTint: gl.getUniformLocation(pAscii, 'uBgTint'),
    fgBase: gl.getUniformLocation(pAscii, 'uFgBase'),
    fgLumBoost: gl.getUniformLocation(pAscii, 'uFgLumBoost'),
  };

  let curW = 0, curH = 0, curDpr = 1;
  function resize(w, h, dpr) {
    curW = w; curH = h; curDpr = dpr;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
  }

  function render(name, timeSec) {
    if (!curW || !curH) return false;
    const vSlot = videos[name] || null;
    if (vSlot) {
      if (!vSlot.ready || vSlot.vid.readyState < 2) return false;
      if (vSlot.vid.paused && !vSlot.vid.ended) vSlot.vid.play().catch(() => {});
    } else if (name === 'cloud') {
      if (!cloudImgReady || !cloudMaskReady) return false;
    }

    // Integer device-pixel cells match cached 1:1 native glyph atlases:
    // cloud & coast use the ultra-fine 4x6 grid (~480x180 chars at 1080p);
    // NYC uses 5x7 (~384x154); procedural beach keeps classic 6x9 (~320x120).
    const isFine = name === 'cloud' || name === 'coast';
    const isHybrid = isFine || name === 'nyc';
    const cw = isFine ? Math.max(4, Math.round(4 * curDpr)) : (name === 'nyc' ? Math.max(5, Math.round(5 * curDpr)) : Math.max(6, Math.round(6 * curDpr)));
    const ch = isFine ? Math.max(6, Math.round(cw * 1.5)) : (name === 'nyc' ? Math.max(7, Math.round(cw * 1.4)) : Math.max(9, Math.round(cw * 1.5)));
    const cols = Math.max(80, Math.ceil(canvas.width / cw));
    const rows = Math.max(40, Math.ceil(canvas.height / ch));
    const atlasTex = getAtlas(cw, ch);
    ensureFbo(cols, rows);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, cols, rows);
    if (vSlot) {
      vSlot.uploadIfNew();
      bindQuad(pNyc);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, vSlot.tex);
      gl.uniform1i(uNyc.video, 0);
      gl.uniform2f(uNyc.vidSize, vSlot.w(), vSlot.h());
      gl.uniform2f(uNyc.vpRes, canvas.width, canvas.height);
      gl.uniform2f(uNyc.gridRes, cols, rows);
    } else if (name === 'cloud') {
      bindQuad(pCloud);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, cloudTex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, cloudMaskTex);
      gl.uniform1i(uCloud.img, 0);
      gl.uniform1i(uCloud.mask, 1);
      gl.uniform2f(uCloud.size, cloudW, cloudH);
      gl.uniform2f(uCloud.vpRes, canvas.width, canvas.height);
      gl.uniform1f(uCloud.time, timeSec);
    } else {
      bindQuad(pBeach);
      gl.uniform2f(uBeach.vpRes, canvas.width, canvas.height);
      gl.uniform2f(uBeach.gridRes, cols, rows);
      gl.uniform1f(uBeach.time, timeSec);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    bindQuad(pAscii);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fboTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, atlasTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, vSlot ? vSlot.tex : videos.nyc.tex);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, cloudTex);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, cloudMaskTex);
    gl.uniform1i(uAscii.scene, 0);
    gl.uniform1i(uAscii.atlas, 1);
    gl.uniform1i(uAscii.video, 2);
    gl.uniform2f(uAscii.vidSize, vSlot ? vSlot.w() : 1276, vSlot ? vSlot.h() : 720);
    gl.uniform1f(uAscii.vidGamma, name === 'coast' ? 0.96 : 0.80);
    gl.uniform1f(uAscii.vidSat, name === 'coast' ? 1.05 : 1.16);
    gl.uniform1i(uAscii.cloudImg, 3);
    gl.uniform1i(uAscii.cloudMask, 4);
    gl.uniform2f(uAscii.cloudSize, cloudW, cloudH);
    gl.uniform1f(uAscii.time, timeSec);
    gl.uniform1f(uAscii.fullResMode, name === 'cloud' ? 2.0 : (vSlot ? 1.0 : 0.0));
    gl.uniform2f(uAscii.res, canvas.width, canvas.height);
    gl.uniform2f(uAscii.cell, cw, ch);
    gl.uniform2f(uAscii.gridRes, cols, rows);
    gl.uniform1f(uAscii.glyphCount, glyphCount);
    gl.uniform1f(uAscii.bgTint, name === 'cloud' ? 0.68 : (name === 'coast' ? 0.66 : (isHybrid ? 0.62 : 0.54)));
    gl.uniform1f(uAscii.fgBase, isFine ? 1.22 : (isHybrid ? 1.24 : 1.28));
    gl.uniform1f(uAscii.fgLumBoost, isHybrid ? 0.14 : 0.28);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return true;
  }

  return {
    resize,
    render,
    setActive: (name, durationMs, locked) => {
      for (const [key, slot] of Object.entries(videos)) {
        if (key === name) {
          slot.desiredDurMs = durationMs || 18000;
          slot.locked = !!locked;
          slot.applyTiming(true);
          slot.vid.play().catch(() => {});
        } else if (!slot.vid.paused) {
          slot.vid.pause();
        }
      }
    },
    isReady: name => name === 'beach' || (name === 'cloud' ? (cloudImgReady && cloudMaskReady) : !!(videos[name] && videos[name].ready)),
  };
}

window.HEATMAP_SCENES = { createEngine };
})();

/* =====================================================================
   US Equity Heatmap — Clean Truecolor Terminal-Character Scenes
   GPU-accelerated 2-pass WebGL ASCII shaders (60fps)
   Scenes:
     * nyc   — Single continuous 270 Park Ave sunset shot synced to slot duration
     * coast — Real 1276x718 coastal headland & rolling turquoise surf video
     * cloud — Continuous non-repeating sunset cumulonimbus over locked ridge
     * beach — Real optical-flow-smoothed golden-hour cove waves (1280x720, 12.8s)
   ===================================================================== */
(() => {
'use strict';

// Classic terminal ASCII character set (includes backslash for diagrid edges) —
// auto-sorted by rendered ink density & indexed into a 64-entry 2x3 shape LUT.
const CHAR_POOL = " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$";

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

// -----------------------------------------------------------------------
// Pass 1D / Single-pass true 2-color shape-matched ANSI terminal renderer (NYC)
// Every pixel is strictly mix(cellBg, cellFg, glyphMask) — ZERO continuous video
// peeking through! Uses 2x3 subcell fg/bg clustering, automatic thin-feature
// inversion (dark spires on bright sky), and a 64-entry shape-matched ASCII LUT.
// -----------------------------------------------------------------------
const FRAG_NYC_TRUE = `
  precision highp float;
  uniform sampler2D uVideo;
  uniform sampler2D uAtlas;
  uniform sampler2D uShapeLut;
  uniform vec2 uVidSize;
  uniform vec2 uRes;
  uniform vec2 uCell;
  uniform float uGlyphCount;
  uniform float uVidGamma;
  uniform float uVidSat;
  uniform float uUnsharp;
  uniform float uSkyBg;
  uniform float uSkyFg;
  uniform float uFromFbo;
  uniform vec2 uGridRes;

  vec3 sampleVid(vec2 screenUv) {
    if (uFromFbo > 0.5) {
      return texture2D(uVideo, vec2(screenUv.x, 1.0 - screenUv.y)).rgb;
    }
    float vidAspect = uVidSize.x / max(1.0, uVidSize.y);
    float vpAspect = uRes.x / max(1.0, uRes.y);
    vec2 scale = vpAspect > vidAspect
      ? vec2(1.0, vidAspect / vpAspect)
      : vec2(vpAspect / vidAspect, 1.0);
    vec2 p = vec2(0.5) + (screenUv - 0.5) * scale;
    vec2 px = 1.0 / max(vec2(1.0), uVidSize);
    vec3 c0 = texture2D(uVideo, clamp(p, 0.001, 0.999)).rgb;
    vec3 nL = texture2D(uVideo, clamp(p + vec2(-px.x, 0.0), 0.001, 0.999)).rgb;
    vec3 nR = texture2D(uVideo, clamp(p + vec2( px.x, 0.0), 0.001, 0.999)).rgb;
    vec3 nU = texture2D(uVideo, clamp(p + vec2(0.0, -px.y), 0.001, 0.999)).rgb;
    vec3 nD = texture2D(uVideo, clamp(p + vec2(0.0,  px.y), 0.001, 0.999)).rgb;
    vec3 blur = (nL + nR + nU + nD) * 0.25;
    vec3 cMin = min(c0, min(min(nL, nR), min(nU, nD)));
    vec3 cMax = max(c0, max(max(nL, nR), max(nU, nD)));
    vec3 c = clamp(c0 + (c0 - blur) * uUnsharp, cMin, cMax);
    c = pow(clamp(c, 0.0, 1.0), vec3(uVidGamma));
    float l = dot(c, vec3(0.299, 0.587, 0.114));
    return clamp(mix(vec3(l), c, uVidSat), 0.0, 1.0);
  }

  float lumOf(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

  void main() {
    vec2 frag = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
    vec2 cellCoord = floor(frag / uCell);
    vec2 cellOrigin = cellCoord * uCell;
    vec2 cellLocal = clamp((frag - cellOrigin) / uCell, 0.0, 0.9999);

    // Sample 2x3 subcell centers inside this terminal cell
    vec2 sUv0 = uFromFbo > 0.5 ? (cellCoord + vec2(0.25, 0.1667)) / uGridRes : (cellOrigin + vec2(uCell.x * 0.25, uCell.y * 0.1667)) / uRes;
    vec2 sUv1 = uFromFbo > 0.5 ? (cellCoord + vec2(0.75, 0.1667)) / uGridRes : (cellOrigin + vec2(uCell.x * 0.75, uCell.y * 0.1667)) / uRes;
    vec2 sUv2 = uFromFbo > 0.5 ? (cellCoord + vec2(0.25, 0.5000)) / uGridRes : (cellOrigin + vec2(uCell.x * 0.25, uCell.y * 0.5000)) / uRes;
    vec2 sUv3 = uFromFbo > 0.5 ? (cellCoord + vec2(0.75, 0.5000)) / uGridRes : (cellOrigin + vec2(uCell.x * 0.75, uCell.y * 0.5000)) / uRes;
    vec2 sUv4 = uFromFbo > 0.5 ? (cellCoord + vec2(0.25, 0.8333)) / uGridRes : (cellOrigin + vec2(uCell.x * 0.25, uCell.y * 0.8333)) / uRes;
    vec2 sUv5 = uFromFbo > 0.5 ? (cellCoord + vec2(0.75, 0.8333)) / uGridRes : (cellOrigin + vec2(uCell.x * 0.75, uCell.y * 0.8333)) / uRes;

    vec3 c0 = sampleVid(sUv0); float l0 = lumOf(c0);
    vec3 c1 = sampleVid(sUv1); float l1 = lumOf(c1);
    vec3 c2 = sampleVid(sUv2); float l2 = lumOf(c2);
    vec3 c3 = sampleVid(sUv3); float l3 = lumOf(c3);
    vec3 c4 = sampleVid(sUv4); float l4 = lumOf(c4);
    vec3 c5 = sampleVid(sUv5); float l5 = lumOf(c5);

    vec3 colAvg = (c0 + c1 + c2 + c3 + c4 + c5) / 6.0;
    float lAvg = (l0 + l1 + l2 + l3 + l4 + l5) / 6.0;
    float lMin = min(min(min(l0, l1), min(l2, l3)), min(l4, l5));
    float lMax = max(max(max(l0, l1), max(l2, l3)), max(l4, l5));
    float lDiff = lMax - lMin;

    // Split subcells into bright (hi) & dark (lo) clusters around mid-threshold
    float thr = mix(lAvg, (lMin + lMax) * 0.5, 0.5);
    vec3 hiSum = vec3(0.0), loSum = vec3(0.0);
    float hiN = 0.0, loN = 0.0, bits = 0.0;

    if (l0 >= thr) { hiSum += c0; hiN += 1.0; bits += 1.0; } else { loSum += c0; loN += 1.0; }
    if (l1 >= thr) { hiSum += c1; hiN += 1.0; bits += 2.0; } else { loSum += c1; loN += 1.0; }
    if (l2 >= thr) { hiSum += c2; hiN += 1.0; bits += 4.0; } else { loSum += c2; loN += 1.0; }
    if (l3 >= thr) { hiSum += c3; hiN += 1.0; bits += 8.0; } else { loSum += c3; loN += 1.0; }
    if (l4 >= thr) { hiSum += c4; hiN += 1.0; bits += 16.0; } else { loSum += c4; loN += 1.0; }
    if (l5 >= thr) { hiSum += c5; hiN += 1.0; bits += 32.0; } else { loSum += c5; loN += 1.0; }

    vec3 hiAvg = hiN > 0.0 ? hiSum / hiN : colAvg;
    vec3 loAvg = loN > 0.0 ? loSum / loN : colAvg;

    float gIdx;
    vec3 cellBg;
    vec3 cellFg;

    if (lDiff < 0.085 || hiN < 0.5 || loN < 0.5) {
      // Smooth sky or solid facade: pure uniform ANSI cell + ink-sorted ramp
      gIdx = lAvg < 0.025
        ? 0.0
        : clamp(1.0 + floor(pow(lAvg, 0.80) * (uGlyphCount - 1.001)), 1.0, uGlyphCount - 1.0);
      cellBg = colAvg * uSkyBg;
      cellFg = clamp(colAvg * uSkyFg, 0.0, 1.0);
    } else {
      // Edge, window, spire, or diagrid: swap fg/bg for thin dark lines on bright sky
      if (hiN > 3.5) {
        cellBg = hiAvg;
        cellFg = loAvg;
        bits = 63.0 - bits;
      } else {
        cellBg = loAvg;
        cellFg = clamp(hiAvg * 1.12, 0.0, 1.0);
      }
      // Subtle contrast floor on gentle cloud gradients so transitions stay cohesive
      float push = smoothstep(0.24, 0.085, lDiff) * 0.34;
      cellBg *= (1.0 - push * 0.85);
      cellFg = clamp(cellFg * (1.0 + push * 0.90), 0.0, 1.0);

      float lutNorm = texture2D(uShapeLut, vec2((bits + 0.5) / 64.0, 0.5)).r;
      gIdx = clamp(floor(lutNorm * 255.0 + 0.5), 0.0, uGlyphCount - 1.0);
    }

    float au = (gIdx + cellLocal.x) / uGlyphCount;
    float mask = texture2D(uAtlas, vec2(au, cellLocal.y)).r;
    gl_FragColor = vec4(mix(cellBg, cellFg, mask), 1.0);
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

  let pNyc, pNycTrue, pCloud, pAscii;
  try {
    pNyc = link(FRAG_NYC);
    pNycTrue = link(FRAG_NYC_TRUE);
    pCloud = link(FRAG_CLOUD);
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
      return hit;
    }
    const tmp = document.createElement('canvas');
    tmp.width = gw;
    tmp.height = gh;
    const tctx = tmp.getContext('2d', { willReadFrequently: true });
    const fontPx = Math.max(3, Math.round(gh * 0.90));
    tctx.font = `700 ${fontPx}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    tctx.textAlign = 'center';
    tctx.textBaseline = 'middle';

    // Measure actual ink density AND 2x3 subcell coverage vector per glyph
    // so smooth gradients stay even and edge cells pick exact ASCII silhouettes.
    const scored = [];
    for (let i = 0; i < CHAR_POOL.length; i++) {
      const ch = CHAR_POOL[i];
      tctx.fillStyle = '#000';
      tctx.fillRect(0, 0, gw, gh);
      tctx.fillStyle = '#fff';
      tctx.fillText(ch, gw * 0.5, gh * 0.54);
      const data = tctx.getImageData(0, 0, gw, gh).data;
      let sum = 0;
      const vec = [0, 0, 0, 0, 0, 0];
      const cnt = [0, 0, 0, 0, 0, 0];
      for (let y = 0; y < gh; y++) {
        const sy = Math.min(2, Math.floor((y * 3) / gh));
        for (let x = 0; x < gw; x++) {
          const sx = x * 2 < gw ? 0 : 1;
          const b = sy * 2 + sx;
          const v = data[(y * gw + x) * 4];
          sum += v;
          vec[b] += v / 255;
          cnt[b] += 1;
        }
      }
      for (let b = 0; b < 6; b++) vec[b] = cnt[b] ? vec[b] / cnt[b] : 0;
      scored.push({ ch, sum, vec });
    }
    scored.sort((a, b) => a.sum - b.sum);
    const count = scored.length;

    // Build 64-entry LUT mapping each 2x3 binary shape pattern to its best ASCII glyph
    const maxBucket = new Array(6).fill(0.01);
    for (const g of scored) {
      for (let b = 0; b < 6; b++) if (g.vec[b] > maxBucket[b]) maxBucket[b] = g.vec[b];
    }
    const lutBytes = new Uint8Array(64 * 4);
    for (let mask = 0; mask < 64; mask++) {
      const target = [0, 1, 2, 3, 4, 5].map(b => ((mask >> b) & 1) ? 1.0 : 0.0);
      let bestIdx = 0, bestErr = Infinity;
      for (let i = 0; i < count; i++) {
        if (mask !== 0 && i === 0) continue; // never pick blank space for visible edges
        const v = scored[i].vec;
        let err = 0;
        for (let b = 0; b < 6; b++) {
          const vn = Math.min(1.0, v[b] / Math.max(0.25, maxBucket[b] * 0.85));
          const d = vn - target[b];
          err += d * d;
        }
        if (err < bestErr) { bestErr = err; bestIdx = i; }
      }
      lutBytes[mask * 4] = bestIdx;
      lutBytes[mask * 4 + 1] = bestIdx;
      lutBytes[mask * 4 + 2] = bestIdx;
      lutBytes[mask * 4 + 3] = 255;
    }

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

    const lutTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 64, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lutBytes);

    atlasCache.set(key, { tex, lutTex, count });
    glyphCount = count;
    return { tex, lutTex, count };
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

  // Forward-only slow-motion videos (all scaled to slot duration + fade-out)
  const videos = {
    nyc: makeVideoSlot('scenes/jpmorgan-nyc.mp4', 0.85, 1276, 720),
    coast: makeVideoSlot('scenes/coastal-waves.mp4', 0.45, 1276, 718),
    beach: makeVideoSlot('scenes/beach-waves.mp4', 1.0, 1280, 720),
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
  const uNycTrue = {
    video: gl.getUniformLocation(pNycTrue, 'uVideo'),
    atlas: gl.getUniformLocation(pNycTrue, 'uAtlas'),
    shapeLut: gl.getUniformLocation(pNycTrue, 'uShapeLut'),
    vidSize: gl.getUniformLocation(pNycTrue, 'uVidSize'),
    res: gl.getUniformLocation(pNycTrue, 'uRes'),
    cell: gl.getUniformLocation(pNycTrue, 'uCell'),
    glyphCount: gl.getUniformLocation(pNycTrue, 'uGlyphCount'),
    vidGamma: gl.getUniformLocation(pNycTrue, 'uVidGamma'),
    vidSat: gl.getUniformLocation(pNycTrue, 'uVidSat'),
    unsharp: gl.getUniformLocation(pNycTrue, 'uUnsharp'),
    skyBg: gl.getUniformLocation(pNycTrue, 'uSkyBg'),
    skyFg: gl.getUniformLocation(pNycTrue, 'uSkyFg'),
    fromFbo: gl.getUniformLocation(pNycTrue, 'uFromFbo'),
    gridRes: gl.getUniformLocation(pNycTrue, 'uGridRes'),
  };
  const uCloud = {
    img: gl.getUniformLocation(pCloud, 'uCloudImg'),
    mask: gl.getUniformLocation(pCloud, 'uCloudMask'),
    size: gl.getUniformLocation(pCloud, 'uCloudSize'),
    vpRes: gl.getUniformLocation(pCloud, 'uVpRes'),
    time: gl.getUniformLocation(pCloud, 'uTime'),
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
  const CELL_W = 3;
  const CELL_H = 5;
  function getGridMetrics() {
    const cw = CELL_W;
    const ch = CELL_H;
    const cols = Math.max(40, Math.ceil(canvas.width / cw));
    const rows = Math.max(24, Math.ceil(canvas.height / ch));
    return { cw, ch, cols, rows };
  }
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

    // Fixed 3x5 physical-pixel terminal grid across all 4 scenes.
    // Every scene uses true 2-color shape-matched 2x3 ANSI terminal rendering
    // (mix(cellBg, cellFg, glyphMask)) with zero continuous video/image bleed:
    //  * nyc, beach, coast -> single-pass video -> pNycTrue
    //  * cloud             -> 2x3 subcell FBO -> pNycTrue
    const { cw, ch, cols, rows } = getGridMetrics();
    const atlas = getAtlas(cw, ch);
    const atlasTex = atlas.tex;

    if (vSlot) {
      vSlot.uploadIfNew();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      bindQuad(pNycTrue);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, vSlot.tex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, atlas.lutTex);
      gl.uniform1i(uNycTrue.video, 0);
      gl.uniform1i(uNycTrue.atlas, 1);
      gl.uniform1i(uNycTrue.shapeLut, 2);
      gl.uniform2f(uNycTrue.vidSize, vSlot.w(), vSlot.h());
      gl.uniform2f(uNycTrue.res, canvas.width, canvas.height);
      gl.uniform2f(uNycTrue.cell, cw, ch);
      gl.uniform1f(uNycTrue.glyphCount, atlas.count);
      if (name === 'nyc') {
        gl.uniform1f(uNycTrue.vidGamma, 0.80);
        gl.uniform1f(uNycTrue.vidSat, 1.18);
        gl.uniform1f(uNycTrue.unsharp, 0.68);
        gl.uniform1f(uNycTrue.skyBg, 0.56);
        gl.uniform1f(uNycTrue.skyFg, 1.44);
      } else if (name === 'coast') {
        gl.uniform1f(uNycTrue.vidGamma, 0.96);
        gl.uniform1f(uNycTrue.vidSat, 1.06);
        gl.uniform1f(uNycTrue.unsharp, 0.50);
        gl.uniform1f(uNycTrue.skyBg, 0.58);
        gl.uniform1f(uNycTrue.skyFg, 1.32);
      } else {
        gl.uniform1f(uNycTrue.vidGamma, 0.94);
        gl.uniform1f(uNycTrue.vidSat, 1.06);
        gl.uniform1f(uNycTrue.unsharp, 0.52);
        gl.uniform1f(uNycTrue.skyBg, 0.56);
        gl.uniform1f(uNycTrue.skyFg, 1.32);
      }
      gl.uniform1f(uNycTrue.fromFbo, 0.0);
      gl.uniform2f(uNycTrue.gridRes, cols, rows);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return true;
    }

    // cloud: Pass 1 at exact 2x3 subcell resolution -> Pass 2 true 2-color ANSI
    const subW = cols * 2, subH = rows * 3;
    ensureFbo(subW, subH);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, subW, subH);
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
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    bindQuad(pNycTrue);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fboTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, atlasTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, atlas.lutTex);
    gl.uniform1i(uNycTrue.video, 0);
    gl.uniform1i(uNycTrue.atlas, 1);
    gl.uniform1i(uNycTrue.shapeLut, 2);
    gl.uniform2f(uNycTrue.vidSize, subW, subH);
    gl.uniform2f(uNycTrue.res, canvas.width, canvas.height);
    gl.uniform2f(uNycTrue.cell, cw, ch);
    gl.uniform1f(uNycTrue.glyphCount, atlas.count);
    gl.uniform1f(uNycTrue.vidGamma, 1.0);
    gl.uniform1f(uNycTrue.vidSat, 1.0);
    gl.uniform1f(uNycTrue.unsharp, 0.0);
    gl.uniform1f(uNycTrue.skyBg, 0.56);
    gl.uniform1f(uNycTrue.skyFg, 1.36);
    gl.uniform1f(uNycTrue.fromFbo, 1.0);
    gl.uniform2f(uNycTrue.gridRes, cols, rows);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return true;
  }

  return {
    resize,
    render,
    setActive: (name, durationMs, locked) => {
      for (const [key, slot] of Object.entries(videos)) {
        if (key === name) {
          slot.desiredDurMs = durationMs || 12800;
          slot.locked = !!locked;
          slot.applyTiming(true);
          slot.vid.play().catch(() => {});
        } else if (!slot.vid.paused) {
          slot.vid.pause();
        }
      }
    },
    isReady: name => name === 'cloud'
      ? (cloudImgReady && cloudMaskReady)
      : !!(videos[name] && videos[name].ready),
  };
}

window.HEATMAP_SCENES = { createEngine };
})();

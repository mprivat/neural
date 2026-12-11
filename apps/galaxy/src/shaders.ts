const NOISE = /* glsl */ `
float hash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float noise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}
float fbm(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    v += a * noise(p);
    p = p * 2.03 + vec3(11.7, 3.1, 7.9);
    a *= 0.5;
  }
  return v;
}
`;

export const skyVertex = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}
`;

export const skyFragment = /* glsl */ `
uniform float uTime;
varying vec3 vDir;
${NOISE}
void main() {
  vec3 d = normalize(vDir);
  float t = uTime * 0.004;
  float n1 = fbm(d * 1.6 + vec3(t, 0.0, -t));
  float n2 = fbm(d * 2.4 + vec3(5.2, t, 1.3));
  float n3 = fbm(d * 5.0 + vec3(-2.0, 9.0, t * 2.0));
  vec3 base = vec3(0.006, 0.008, 0.018);
  vec3 violet = vec3(0.19, 0.07, 0.33);
  vec3 teal = vec3(0.03, 0.22, 0.21);
  vec3 blue = vec3(0.03, 0.07, 0.20);
  float mViolet = smoothstep(0.42, 0.80, n1 + d.y * 0.22 + d.x * 0.12);
  float mTeal = smoothstep(0.46, 0.84, n2 - d.y * 0.26 + d.z * 0.10);
  float mBlue = smoothstep(0.35, 0.75, n3);
  vec3 col = base + violet * mViolet * 0.42 + teal * mTeal * 0.4 + blue * mBlue * 0.1;
  col *= 0.55 + 0.6 * n3;
  gl_FragColor = vec4(col, 1.0);
}
`;

export const starVertex = /* glsl */ `
uniform float uTime;
uniform float uDpr;
attribute float aSize;
attribute float aPhase;
attribute vec3 aColor;
varying vec3 vColor;
varying float vI;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float tw = 0.65 + 0.35 * sin(uTime * (0.6 + aPhase * 1.8) + aPhase * 40.0);
  gl_PointSize = aSize * uDpr;
  vColor = aColor;
  vI = tw;
}
`;

export const starFragment = /* glsl */ `
varying vec3 vColor;
varying float vI;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  float a = exp(-r2 * 4.0);
  gl_FragColor = vec4(vColor * a * vI, 1.0);
}
`;

const TIMELINE = /* glsl */ `
uniform float uNow;
float bornAt(float birth) { return smoothstep(0.0, 0.004, uNow - birth); }
float flashAt(float birth) { return uNow >= birth ? exp(-(uNow - birth) * 38.0) : 0.0; }
`;

export const nodeVertex = /* glsl */ `
uniform float uTime;
uniform float uScale;
attribute vec3 aColor;
attribute float aSize;
attribute float aPhase;
attribute float aBirth;
attribute float aLevel;
attribute float aFire;
varying vec3 vColor;
varying float vI;
varying float vHeat;
${TIMELINE}
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float born = bornAt(aBirth);
  float flash = flashAt(aBirth);
  float since = uTime - aFire;
  float fire = since > 0.0 ? exp(-since * 2.2) : 0.0;
  float tw = 0.86 + 0.14 * sin(uTime * (1.0 + aPhase) + aPhase * 50.0);
  float size = aSize * (1.0 + flash * 1.6 + fire * 0.9) * mix(0.75, 1.0, min(aLevel, 1.0));
  gl_PointSize = clamp(size * uScale / -mv.z, 1.6, 300.0) * born;
  vColor = aColor;
  vHeat = flash + fire;
  vI = born * tw * aLevel * (1.0 + flash * 2.5 + fire * 1.8);
}
`;

export const nodeFragment = /* glsl */ `
varying vec3 vColor;
varying float vI;
varying float vHeat;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  float r = sqrt(r2);
  float core = exp(-r2 * 34.0);
  float glow = exp(-r2 * 7.5);
  float halo = pow(1.0 - r, 2.6) * 0.22;
  vec3 hot = mix(vColor, vec3(1.0), 0.6);
  vec3 col = vColor * (glow * 0.8 + halo) + hot * core * (0.9 + vHeat);
  gl_FragColor = vec4(col * vI, 1.0);
}
`;

export const edgeVertex = /* glsl */ `
attribute vec3 aColor;
attribute float aAlpha;
attribute float aBirth;
attribute float aLevel;
attribute float aFire;
varying vec3 vColor;
varying float vA;
varying float vFire;
${TIMELINE}
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vColor = aColor;
  vA = aAlpha * aLevel * bornAt(aBirth) * (1.0 + flashAt(aBirth) * 5.0);
  vFire = aFire;
}
`;

export const edgeFragment = /* glsl */ `
uniform float uTime;
varying vec3 vColor;
varying float vA;
varying float vFire;
void main() {
  float wave = exp(-abs(uTime - vFire) * 7.0);
  vec3 col = vColor * vA + mix(vColor, vec3(1.0), 0.35) * wave * 1.05;
  gl_FragColor = vec4(col, 1.0);
}
`;

export const pulseVertex = /* glsl */ `
uniform float uTime;
uniform float uScale;
attribute vec3 aEnd;
attribute vec3 aColor;
attribute float aSpeed;
attribute float aOffset;
attribute float aBirth;
attribute float aLevel;
varying vec3 vColor;
varying float vI;
${TIMELINE}
void main() {
  float t = fract(uTime * aSpeed + aOffset);
  vec4 mv = modelViewMatrix * vec4(mix(position, aEnd, t), 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(5.0 * uScale / -mv.z, 1.0, 26.0);
  vColor = aColor;
  vI = sin(3.14159 * t) * bornAt(aBirth) * min(aLevel, 1.6);
}
`;

export const pulseFragment = /* glsl */ `
varying vec3 vColor;
varying float vI;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  float a = exp(-r2 * 5.0);
  gl_FragColor = vec4(mix(vColor, vec3(1.0), 0.45) * a * vI * 0.9, 1.0);
}
`;

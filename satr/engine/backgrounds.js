// flowcraft — living backgrounds (own WebGL implementations).
// Measured targets (references/motion-language.md §10):
//   silk : ONE accent on near-black, 60–90 % of the frame near-black, temporal frequencies 0.08–0.22 rad/s (29–78 s cycles)
//   mesh : 3–5 colour spots on Lissajous paths, cycle 7–21 s at speed 1, inverse-distance blend, film grain
//   blobs: 3 huge soft ellipses of one hue family on a light base, slow drift + rotation
//   glow : one accent glow in a corner on a light/dark base, breathing (cycle ≥ 8 s)
// Every type adds ~1/255 triangular grain so large gradients never band (acceptance: no step > 3/255).
// Time is the GLOBAL film time: the background never restarts at a cut.

const VERT = `attribute vec2 p; varying vec2 uv; void main(){ uv = p*0.5+0.5; gl_Position = vec4(p,0.,1.); }`;

const COMMON = `
precision highp float;
varying vec2 uv;
uniform float uTime, uAspect, uSpeed, uIntensity;
uniform vec3 uBase, uC0, uC1, uC2, uC3, uC4;
uniform int uCount;
uniform vec2 uCorner;
float hash(vec2 p){ return fract(sin(dot(p, vec2(41.31, 289.17))) * 43758.5453); }
vec3 dither(vec3 c){ float n = hash(gl_FragCoord.xy + fract(uTime)) + hash(gl_FragCoord.yx * 1.7) - 1.0; return c + n / 255.0; }
vec3 colAt(int i){ if(i==0) return uC0; if(i==1) return uC1; if(i==2) return uC2; if(i==3) return uC3; return uC4; }
uniform float uVignette, uGrain;
// optional finishing (spec.vignette / spec.grain); both 0 by default = the colour passes through unchanged
vec3 post(vec3 c){
  if (uVignette > 0.0) { vec2 d = (uv - 0.5) * vec2(uAspect, 1.); c *= 1.0 - uVignette * smoothstep(0.35, 1.25, length(d) * 1.35); }
  if (uGrain > 0.0) c += (hash(gl_FragCoord.xy * 0.73 + floor(uTime * 24.) * 1.3) - 0.5) * uGrain * 0.12;
  return c;
}
`;

const FRAG = {
  solid: COMMON + `void main(){ gl_FragColor = vec4(dither(post(uBase)), 1.); }`,

  // satin-like folds: a slowly warped height field lit from the upper left; only lit faces take the accent
  silk: COMMON + `
  float field(vec2 q, float t){
    vec2 w = q;
    w += 0.9 * vec2(sin(q.y*0.9 + t*0.19), sin(q.x*0.7 - t*0.14));
    w += 0.45* vec2(sin(w.y*1.6 - t*0.12), sin(w.x*1.4 + t*0.09));
    return sin(w.x*0.6 + w.y*1.4 + t*0.13) + 0.5*sin(w.x*0.9 - w.y*1.0 - t*0.08 + 1.3);
  }
  void main(){
    float t = uTime * uSpeed;
    vec2 q = (uv - 0.5) * vec2(uAspect, 1.) * 2.0;
    float e = 0.012, h = field(q,t);
    vec3 n = normalize(vec3(-(field(q+vec2(e,0.),t)-h)/e*2.4, -(field(q+vec2(0.,e),t)-h)/e*2.4, 1.));
    vec3 L = normalize(vec3(-0.45, 0.7, 0.45));
    float lit = pow(max(dot(n,L),0.), 26.0) * (0.15 + 0.85*clamp((h+1.5)/3.0,0.,1.));
    float glint = pow(max(dot(n, normalize(L+vec3(0,0,1))),0.), 200.0);
    vec3 c = uBase + (1.0 - exp(-(uC0*lit*0.85*uIntensity + mix(uC0, vec3(1.), 0.35)*glint*0.9)));
    gl_FragColor = vec4(dither(post(c)), 1.);
  }`,

  // colour spots wandering on Lissajous paths, inverse-distance blend, gentle swirl
  mesh: COMMON + `
  void main(){
    float t = 0.5 * uTime * uSpeed;
    vec2 q = uv; q.x = (q.x - 0.5) * uAspect + 0.5;
    float r = length(uv - 0.5);
    float a = -1.0 * r; q = vec2(cos(a)*(q.x-.5)-sin(a)*(q.y-.5), sin(a)*(q.x-.5)+cos(a)*(q.y-.5)) + .5;
    vec3 acc = vec3(0.); float wsum = 0.;
    for (int i = 0; i < 5; i++) {
      if (i >= uCount) break;
      float fi = float(i);
      float b = 0.6 + fract(fi/3.0)*0.9, c = 0.8 + fract((fi+1.0)/4.0), ph = fi*0.37;
      vec2 pos = 0.5 + 0.45*vec2(sin(t*b + ph)*uAspect*0.8, cos(t*c + ph*1.5));
      pos.x = (pos.x - 0.5) + 0.5;
      float w = 1.0 / (pow(length(q - pos), 2.2) + 0.02);
      acc += colAt(i) * w; wsum += w;
    }
    vec3 c = mix(uBase, acc / wsum, uIntensity);
    float g = hash(gl_FragCoord.xy*0.5 + floor(uTime*24.)) - 0.5;
    c += g * 0.035;
    gl_FragColor = vec4(dither(post(c)), 1.);
  }`,

  // three large soft ellipses (one hue family) drifting on a light base
  blobs: COMMON + `
  float blob(vec2 q, vec2 c, vec2 s, float ang){
    vec2 d = q - c; float ca = cos(ang), sa = sin(ang);
    d = vec2(ca*d.x - sa*d.y, sa*d.x + ca*d.y) / s;
    return exp(-dot(d,d));
  }
  void main(){
    float t = uTime * uSpeed;
    vec2 q = (uv - 0.5) * vec2(uAspect, 1.);
    vec3 c = uBase;
    float b0 = blob(q, vec2(-0.55 + 0.25*sin(t*0.11), -0.25 + 0.15*sin(t*0.07+1.)), vec2(0.95,0.45), 0.4 + t*0.05);
    float b1 = blob(q, vec2( 0.45 + 0.20*sin(t*0.09+2.), 0.20 + 0.18*sin(t*0.12)), vec2(0.75,0.38), -0.6 - t*0.04);
    float b2 = blob(q, vec2( 0.05 + 0.30*sin(t*0.06+4.), -0.40 + 0.12*sin(t*0.10+3.)), vec2(0.60,0.30), 1.2 + t*0.03);
    c = mix(c, uC0, b0*0.85*uIntensity);
    c = mix(c, uC1, b1*0.80*uIntensity);
    c = mix(c, uC2, b2*0.70*uIntensity);
    gl_FragColor = vec4(dither(post(c)), 1.);
  }`,

  // aurora: soft vertical curtain bands (one per colour) swaying slowly over the base, brightest near the top,
  // fading downward; fine vertical striations ride inside each curtain
  aurora: COMMON + `
  void main(){
    float t = uTime * uSpeed;
    vec2 q = (uv - 0.5) * vec2(uAspect, 1.);
    vec3 c = uBase;
    for (int i = 0; i < 5; i++) {
      if (i >= uCount) break;
      float fi = float(i);
      float x0 = (fi + 0.5) / float(uCount) - 0.5;
      float sway = 0.22*sin(q.y*1.7 + t*0.23 + fi*1.9) + 0.10*sin(q.y*3.9 - t*0.31 + fi*0.7);
      float d = q.x/uAspect - x0*0.9 - sway*0.6;
      float band = exp(-d*d / (0.010 + 0.006*sin(t*0.17 + fi)));
      float stri = 0.9 + 0.1*sin(q.x*140.0 + sway*30.0 + t*0.4 + fi*3.0);
      float vert = smoothstep(-0.55, 0.15, q.y + 0.12*sin(t*0.2 + fi)) * (1.0 - smoothstep(0.35, 0.62, q.y));
      c += colAt(i) * band * stri * vert * 0.85 * uIntensity;
    }
    c = uBase + (1.0 - exp(-(c - uBase) * 1.15));
    gl_FragColor = vec4(dither(post(c)), 1.);
  }`,

  // one accent glow from a corner, breathing slowly
  glow: COMMON + `
  void main(){
    float t = uTime * uSpeed;
    vec2 q = (uv - uCorner) * vec2(uAspect, 1.);
    vec2 drift = 0.06*vec2(sin(t*0.21), cos(t*0.17));
    float r = length(q - drift) / (0.95 + 0.08*sin(t*0.13));
    float g = exp(-r*r*2.2);
    vec3 c = mix(uBase, uC0, clamp(g*uIntensity, 0., 1.));
    gl_FragColor = vec4(dither(post(c)), 1.);
  }`,
};

const hex = h => {
  let s = String(h || '#000').replace('#', '');
  if (s.length === 3) s = s.split('').map(c => c + c).join('');
  const n = parseInt(s.slice(0, 6), 16);
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
};

export class Background {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext('webgl', { preserveDrawingBuffer: true, antialias: false });
    this.progs = {};
    const gl = this.gl;
    if (!gl) return;   // no WebGL (some in-app browsers / blocked GPU): the caller paints a CSS fallback instead of throwing
    this.buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  }
  prog(type) {
    if (this.progs[type]) return this.progs[type];
    const gl = this.gl;
    const sh = (k, src) => { const s = gl.createShader(k); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FRAG[type] || FRAG.solid));
    gl.linkProgram(p);
    return (this.progs[type] = p);
  }
  // spec: { type, base, colors:[...], speed, intensity, corner:[x,y] }  (corner in uv, 0..1, y up)
  render(spec, timeMs, aspect) {
    if (!this.gl) { this.canvas.style.background = spec.base || '#FAF9FE'; return; }   // no WebGL: flat base colour (follows the animated base)
    const gl = this.gl, type = FRAG[spec.type] ? spec.type : 'solid';
    const p = this.prog(type);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(p);
    const loc = gl.getAttribLocation(p, 'p');
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const U = n => gl.getUniformLocation(p, n);
    gl.uniform1f(U('uTime'), timeMs / 1000);
    gl.uniform1f(U('uAspect'), aspect);
    gl.uniform1f(U('uSpeed'), spec.speed ?? 1);
    gl.uniform1f(U('uIntensity'), spec.intensity ?? 1);
    gl.uniform3fv(U('uBase'), hex(spec.base ?? '#000000'));
    const cols = spec.colors?.length ? spec.colors : [spec.accent ?? '#2E6BE6'];
    ['uC0', 'uC1', 'uC2', 'uC3', 'uC4'].forEach((n, i) => gl.uniform3fv(U(n), hex(cols[Math.min(i, cols.length - 1)])));
    gl.uniform1i(U('uCount'), Math.min(5, cols.length));
    gl.uniform2fv(U('uCorner'), spec.corner ?? [0.1, 0.1]);
    gl.uniform1f(U('uVignette'), spec.vignette === true ? 0.45 : +spec.vignette || 0);
    gl.uniform1f(U('uGrain'), spec.grain === true ? 0.3 : +spec.grain || 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}

/* Kanshan3D — 零依赖 WebGL 低模吉祥物（程序化建模 + flat shading）
 * 角色为原创设计「闻闻」：白色雪团小兽、圆耳、蓝围巾、小鼻子。
 * API: Kanshan3D.mount(canvas,{state}) → {setState, destroy}; Kanshan3D.supported()
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Kanshan3D = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var STATES = ['idle', 'sniff', 'run', 'land'];
  var DPR_MAX = 2;
  var COLORS = {
    fur: [0.97, 0.97, 0.955], ink: [0.075, 0.075, 0.085], shine: [1, 1, 1]
  };
  var LIGHT_DIR = norm([-0.45, 0.8, 0.65]);

  // ---------- 向量 / 矩阵（列主序） ----------
  function norm(v) { var l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
  function ident() { return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
  function mul(a, b) {
    var o = new Float32Array(16);
    for (var c = 0; c < 4; c++) for (var r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
    return o;
  }
  function T(x, y, z) { var m = ident(); m[12] = x; m[13] = y; m[14] = z; return m; }
  function S(x, y, z) { var m = ident(); m[0] = x; m[5] = y; m[10] = z; return m; }
  function R(axis, a) {
    var m = ident(), c = Math.cos(a), s = Math.sin(a);
    if (axis === 0) { m[5] = c; m[6] = s; m[9] = -s; m[10] = c; }
    else if (axis === 1) { m[0] = c; m[2] = -s; m[8] = s; m[10] = c; }
    else { m[0] = c; m[1] = s; m[4] = -s; m[5] = c; }
    return m;
  }
  function chain() { var m = arguments[0]; for (var i = 1; i < arguments.length; i++) m = mul(m, arguments[i]); return m; }
  function persp(fovy, asp, n, f) {
    var t = 1 / Math.tan(fovy / 2), m = new Float32Array(16);
    m[0] = t / asp; m[5] = t; m[10] = (f + n) / (n - f); m[11] = -1; m[14] = 2 * f * n / (n - f);
    return m;
  }

  // ---------- 程序化几何 ----------
  // 旋转体：profile 为 [r,y] 序列（逆时针：自下而上），按 (sx,sy,sz) 缩放、(ox,oy,oz) 平移；输出逐面法线
  function lathe(profile, segs, sx, sy, sz, ox, oy, oz) {
    var pos = [], nor = [];
    sx = sx || 1; sy = sy || 1; sz = sz || 1; ox = ox || 0; oy = oy || 0; oz = oz || 0;
    function pt(i, j) {
      var a = j / segs * Math.PI * 2, p = profile[i];
      return [p[0] * Math.sin(a) * sx + ox, p[1] * sy + oy, p[0] * Math.cos(a) * sz + oz];
    }
    function tri(a, b, c, hint) {
      var u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      var n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      if (Math.hypot(n[0], n[1], n[2]) < 1e-9) return; // 极点退化三角形
      if (n[0] * hint[0] + n[1] * hint[1] + n[2] * hint[2] < 0) { n = [-n[0], -n[1], -n[2]]; }
      n = norm(n);
      pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      for (var k = 0; k < 3; k++) nor.push(n[0], n[1], n[2]);
    }
    for (var i = 0; i < profile.length - 1; i++) {
      var dr = profile[i + 1][0] - profile[i][0], dy = profile[i + 1][1] - profile[i][1];
      for (var j = 0; j < segs; j++) {
        var am = (j + 0.5) / segs * Math.PI * 2;
        var hint = [dy * Math.sin(am) / sx, -dr / sy, dy * Math.cos(am) / sz]; // 期望外法线
        var a = pt(i, j), b = pt(i, j + 1), c = pt(i + 1, j), d = pt(i + 1, j + 1);
        tri(a, b, c, hint); tri(b, d, c, hint);
      }
    }
    return { pos: pos, nor: nor };
  }
  function ellipsoid(rings, segs, rx, ry, rz, ox, oy, oz) {
    var prof = [];
    for (var i = 0; i <= rings; i++) { var t = Math.PI * i / rings; prof.push([Math.sin(t), -Math.cos(t)]); }
    return lathe(prof, segs, rx, ry, rz, ox, oy, oz);
  }
  function torus(R0, r0, segs, tube) {
    var prof = [];
    for (var i = 0; i <= tube; i++) { var t = Math.PI * 2 * i / tube - Math.PI / 2; prof.push([R0 + r0 * Math.cos(t), r0 * Math.sin(t)]); }
    return lathe(prof, segs);
  }
  function disc(r, segs) {
    var pos = [], nor = [];
    for (var j = 0; j < segs; j++) {
      var a = j / segs * Math.PI * 2, b = (j + 1) / segs * Math.PI * 2;
      pos.push(0, 0, 0, Math.sin(a) * r, 0, Math.cos(a) * r, Math.sin(b) * r, 0, Math.cos(b) * r);
      nor.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    }
    return { pos: pos, nor: nor };
  }

  // 部件定义：name, parent, 几何, 颜色, 静态位姿 [x,y,z, rx,ry,rz]
  // 造型依据知乎官方刘看山三视图：头身一体的白色竖长胶囊、尖耳、前突的大黑鼻、小黑点眼、细黑手臂、黑腿圆头鞋、白球尾巴
  function buildParts() {
    var body = lathe([[0, 0.5], [0.4, 0.52], [0.57, 0.68], [0.62, 1.05], [0.6, 1.5], [0.55, 1.9], [0.46, 2.2], [0.3, 2.36], [0, 2.4]], 16, 1, 1, 0.9);
    var ear = lathe([[0, 0], [0.19, 0.02], [0.13, 0.16], [0, 0.36]], 5, 1, 1, 0.7);
    var muzzle = lathe([[0, -0.02], [0.24, 0.02], [0.2, 0.22], [0.12, 0.36], [0, 0.4]], 10, 1, 1, 0.85);
    var nose = ellipsoid(5, 10, 0.2, 0.17, 0.16);
    var eye = ellipsoid(3, 6, 0.036, 0.046, 0.025);
    var arm = lathe([[0, 0.03], [0.055, 0], [0.055, -0.5], [0.06, -0.58], [0, -0.6]], 6);
    var hand = ellipsoid(3, 6, 0.08, 0.1, 0.06);
    var leg = lathe([[0, 0.62], [0.085, 0.6], [0.085, 0.1], [0, 0.08]], 7);
    var foot = ellipsoid(4, 8, 0.15, 0.1, 0.2, 0, 0.09, 0.05);
    return [
      ['root', null, null],
      ['body', 'root', body, 'fur'],
      ['tail', 'root', ellipsoid(5, 8, 0.19, 0.19, 0.19), 'fur', [0, 0.92, -0.58]],
      ['armL', 'root', arm, 'ink', [-0.6, 1.42, 0.02]],
      ['armR', 'root', arm, 'ink', [0.6, 1.42, 0.02]],
      ['handL', 'armL', hand, 'ink', [-0.02, -0.62, 0.02]],
      ['handR', 'armR', hand, 'ink', [0.02, -0.62, 0.02]],
      ['footL', 'root', foot, 'ink', [-0.21, 0, 0]],
      ['footR', 'root', foot, 'ink', [0.21, 0, 0]],
      ['legL', 'footL', leg, 'ink'],
      ['legR', 'footR', leg, 'ink'],
      ['head', 'root', null, null, [0, 1.92, 0]],
      ['earL', 'head', ear, 'fur', [-0.29, 0.3, -0.05, 0, 0, 0.32]],
      ['earR', 'head', ear, 'fur', [0.29, 0.3, -0.05, 0, 0, -0.32]],
      ['eyeL', 'head', eye, 'ink', [-0.34, 0.1, 0.43, 0, -0.62, 0]],
      ['eyeR', 'head', eye, 'ink', [0.34, 0.1, 0.43, 0, 0.62, 0]],
      ['muzzle', 'head', muzzle, 'fur', [0, -0.02, 0.36, 1.5708, 0, 0]],
      ['nose', 'head', nose, 'ink', [0, -0.02, 0.74]],
      ['shine', 'nose', ellipsoid(2, 5, 0.05, 0.03, 0.02), 'shine', [-0.07, 0.09, 0.11, 0.3, 0, 0]]
    ];
  }

  // ---------- 姿态：每个状态给出目标姿态参数 ----------
  var REST = { y: 0, ry: 0, lean: 0, squash: 1, hy: 0, hx: 0, hz: 0, nose: 1, armL: 0, armR: 0, spread: 0.18,
    fLz: 0, fRz: 0, fLy: 0, fRy: 0, ear: 0, tail: 0 };
  function poseFor(state, t, ts) {
    var p = Object.assign({}, REST), s = Math.sin;
    if (state === 'idle') {
      p.y = 0.03 * s(t * 2); p.squash = 1 + 0.012 * s(t * 2 + 1);
      p.ry = 0.45 * s(t * 0.45); p.armL = 0.08 * s(t * 2); p.armR = -p.armL;
      p.ear = 0.05 * s(t * 1.3); p.tail = 0.2 * s(t * 1.7);
    } else if (state === 'sniff') {
      p.lean = 0.12; p.hx = 0.16; p.hz = 0.08;
      p.hy = 0.38 * s(t * 2.6); p.nose = 1 + 0.18 * Math.max(0, s(t * 14));
      p.ry = 0.25; p.ear = 0.12 * s(t * 5); p.spread = 0.3; p.armL = -0.35; p.armR = -0.35; p.tail = 0.4 * s(t * 6);
    } else if (state === 'run') {
      var c = t * 11;
      p.y = 0.07 * Math.abs(s(c)); p.lean = 0.16; p.ry = 0.55;
      p.armL = 0.9 * s(c); p.armR = -0.9 * s(c); p.spread = 0.3;
      p.fLz = 0.16 * s(c); p.fRz = -0.16 * s(c);
      p.fLy = 0.06 * Math.max(0, s(c)); p.fRy = 0.06 * Math.max(0, -s(c));
      p.ear = 0.15 * s(c * 0.5); p.tail = 0.5 * s(c); p.hx = 0.05;
    } else if (state === 'land') {
      var D = 0.6; // 跳跃时长
      if (ts < 0.12) { p.squash = 1 - ts * 1.2; }
      else if (ts < 0.12 + D) { var k = (ts - 0.12) / D; p.y = 0.55 * 4 * k * (1 - k); p.squash = 1.06; p.armL = p.armR = -2.2 * s(Math.PI * k); p.spread = 0.5; }
      else if (ts < 0.12 + D + 0.25) { var q = (ts - 0.12 - D) / 0.25; p.squash = 1 - 0.13 * s(Math.PI * q); }
      p.ry = 0; if (ts > 0.12 + D) { p.armL = p.armR = -0.5; p.spread = 0.55; }
    }
    return p;
  }
  var LAND_END = 1.1;

  // ---------- WebGL ----------
  var VS = 'attribute vec3 aP;attribute vec3 aN;uniform mat4 uM;uniform mat4 uVP;varying vec3 vN;' +
    'void main(){vN=(uM*vec4(aN,0.0)).xyz;gl_Position=uVP*uM*vec4(aP,1.0);}';
  var FS = 'precision mediump float;varying vec3 vN;uniform vec3 uC;uniform vec3 uL;uniform float uA;' +
    'void main(){if(uA<1.0){gl_FragColor=vec4(0.0,0.0,0.0,uA);return;}vec3 n=normalize(vN);' +
    'float d=max(dot(n,uL),0.0);vec3 amb=mix(vec3(0.5,0.53,0.62),vec3(0.74,0.74,0.76),n.y*0.5+0.5);' +
    'vec3 c=uC*(amb+vec3(1.0,0.95,0.86)*d*0.48);gl_FragColor=vec4(pow(c,vec3(0.95)),1.0);}';

  var supportCache = null;
  function supported() {
    if (supportCache !== null) return supportCache;
    try {
      var c = document.createElement('canvas');
      supportCache = !!(window.WebGLRenderingContext && (c.getContext('webgl') || c.getContext('experimental-webgl')));
    } catch (e) { supportCache = false; }
    return supportCache;
  }

  function compile(gl, type, src) {
    var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }

  function mount(canvas, opts) {
    opts = opts || {};
    var gl = canvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: true }) ||
      canvas.getContext('experimental-webgl');
    if (!gl) throw new Error('WebGL unavailable');
    var prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog); gl.useProgram(prog);
    var loc = {};
    ['aP', 'aN'].forEach(function (k) { loc[k] = gl.getAttribLocation(prog, k); });
    ['uM', 'uVP', 'uC', 'uL', 'uA'].forEach(function (k) { loc[k] = gl.getUniformLocation(prog, k); });
    gl.uniform3fv(loc.uL, LIGHT_DIR);

    var buffers = [], tris = 0;
    function upload(geo) {
      var p = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, p); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(geo.pos), gl.STATIC_DRAW);
      var n = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, n); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(geo.nor), gl.STATIC_DRAW);
      buffers.push(p, n); tris += geo.pos.length / 9;
      return { p: p, n: n, count: geo.pos.length / 3 };
    }
    var cache = new Map(), parts = {}, order = [];
    buildParts().forEach(function (d) {
      var geo = d[2], o = d[4] || [0, 0, 0, 0, 0, 0];
      var mesh = null;
      if (geo) { mesh = cache.get(geo) || upload(geo); cache.set(geo, mesh); }
      var part = { name: d[0], parent: d[1], mesh: mesh, color: COLORS[d[3]],
        base: chain(T(o[0], o[1], o[2]), R(1, o[4] || 0), R(0, o[3] || 0), R(2, o[5] || 0)) };
      parts[d[0]] = part; order.push(part);
    });
    var shadow = upload(disc(0.62, 16));

    gl.enable(gl.DEPTH_TEST);
    gl.enableVertexAttribArray(loc.aP); gl.enableVertexAttribArray(loc.aN);

    var reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    var state = 'idle', stateT0 = 0, pose = Object.assign({}, REST), raf = 0, alive = true, t0 = now(), last = 0;
    var hidden = false, offscreen = false, io = null;

    function now() { return (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000; }

    function local(name, p) {
      var b = parts[name].base;
      switch (name) {
        case 'root': return chain(T(0, p.y, 0), R(1, p.ry), R(0, p.lean), S(1 / Math.sqrt(p.squash), p.squash, 1 / Math.sqrt(p.squash)));
        case 'head': return chain(b, T(0, 0, p.hz * 0.6), R(1, p.hy * 0.35), R(0, p.hx * 0.5));
        case 'armL': return chain(b, R(2, -p.spread), R(0, p.armL));
        case 'armR': return chain(b, R(2, p.spread), R(0, p.armR));
        case 'footL': return chain(b, T(0, p.fLy, p.fLz));
        case 'footR': return chain(b, T(0, p.fRy, p.fRz));
        case 'earL': return chain(b, R(2, p.ear));
        case 'earR': return chain(b, R(2, -p.ear));
        case 'nose': return chain(b, S(p.nose, p.nose, p.nose));
        case 'tail': return chain(b, R(1, p.tail));
      }
      return b;
    }

    function draw(mesh, m, color, alpha) {
      gl.uniformMatrix4fv(loc.uM, false, m);
      gl.uniform3fv(loc.uC, color || [0, 0, 0]);
      gl.uniform1f(loc.uA, alpha);
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.p); gl.vertexAttribPointer(loc.aP, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.n); gl.vertexAttribPointer(loc.aN, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    }

    function resize() {
      var dpr = Math.min(window.devicePixelRatio || 1, DPR_MAX);
      var w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    }

    function render() {
      resize();
      var t = now() - t0, ts = now() - stateT0;
      var target = reduce ? poseFor(state, state === 'land' ? 0 : 0.6, LAND_END + 1) : poseFor(state, t, ts);
      var dt = Math.min(0.05, t - last); last = t;
      var k = reduce || state === 'land' ? 1 : 1 - Math.exp(-dt * 9); // 状态切换平滑过渡
      for (var key in pose) pose[key] += (target[key] - pose[key]) * k;
      if (state === 'land' && !reduce) pose.ry = target.ry;

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      var vp = mul(persp(0.5, canvas.width / canvas.height, 0.5, 30), chain(R(0, 0.1), T(0, -1.22, -9.2)));
      gl.uniformMatrix4fv(loc.uVP, false, vp);

      // 地面柔影（随跳跃变小变淡）
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      var sh = 1 - Math.min(0.5, pose.y);
      draw(shadow, chain(T(0, 0.002, 0.02), S(sh, 1, sh * 0.8)), null, 0.1 * sh);
      draw(shadow, chain(T(0, 0.003, 0.02), S(sh * 0.7, 1, sh * 0.56)), null, 0.08 * sh);
      gl.depthMask(true); gl.disable(gl.BLEND);

      var world = {};
      order.forEach(function (part) {
        var m = local(part.name, pose);
        world[part.name] = part.parent ? mul(world[part.parent], m) : m;
        if (part.mesh) draw(part.mesh, world[part.name], part.color, 1);
      });
    }

    function animating() { return !reduce && !(state === 'land' && now() - stateT0 > LAND_END + 0.5); }
    function loop() {
      raf = 0;
      if (!alive) return;
      render();
      if (animating() && !hidden && !offscreen) raf = requestAnimationFrame(loop);
    }
    function kick() { if (alive && !raf && !hidden && !offscreen) raf = requestAnimationFrame(loop); }
    function onVis() { hidden = document.hidden; if (hidden) { cancelAnimationFrame(raf); raf = 0; } else kick(); }
    document.addEventListener('visibilitychange', onVis);
    if (typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver(function (es) { offscreen = !es[0].isIntersecting; if (!offscreen) kick(); });
      io.observe(canvas);
    }
    var onResize = function () { if (!raf) render(); };
    window.addEventListener('resize', onResize);

    function setState(s) {
      if (STATES.indexOf(s) < 0) s = 'idle';
      if (s === state && s !== 'land') return;
      state = s; stateT0 = now(); kick();
    }
    setState(opts.state || 'idle');
    if (state === 'idle') kick();

    return {
      setState: setState,
      getState: function () { return state; },
      triangles: tris,
      destroy: function () {
        alive = false; cancelAnimationFrame(raf); raf = 0;
        document.removeEventListener('visibilitychange', onVis);
        window.removeEventListener('resize', onResize);
        if (io) io.disconnect();
        buffers.forEach(function (b) { gl.deleteBuffer(b); });
        gl.deleteProgram(prog);
      }
    };
  }

  return { mount: mount, supported: supported, STATES: STATES };
});

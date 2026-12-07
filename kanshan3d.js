/* 刘看山 · 参数化 WebGL 网格。坐标以三视图标定，+Y 向上，+Z 为鼻尖。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Kanshan3D = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STATES = ['idle', 'sniff', 'run', 'land'];
  // profile rows: height, half width, back depth, base front depth, snout extension.
  // Model and lens are also read by the offline multi-view fitting tool.
  const FIT = {
    "profile": [
      [52,0,0,0,0],
      [53,20.093,27.337,25.63,0],
      [56,31.227,40.019,39.11,0],
      [61,39.774,49.784,48.403,0],
      [68,46.87,57.438,56.089,0],
      [79,54.844,62.538,59.976,0],
      [93,62.486,64.71,60.36,0],
      [107,65.318,64.022,58.147,0],
      [126,66.08,59.734,53.851,0],
      [146,65.815,56.874,46.656,0],
      [155,65.057,56.061,45.882,1],
      [161,63.861,56.078,46.351,4],
      [167,62.35,56.408,47.253,12],
      [175,59.797,56.925,49.304,28],
      [181,58.205,57.233,49.673,42],
      [188,56.714,57.711,49.924,51],
      [196,55.099,58.02,49.927,57],
      [205,54.065,57.724,49.699,61],
      [213,53.441,56.637,49.184,62],
      [219,52.824,54.193,47.423,62],
      [224,51.636,50.617,45.519,57],
      [227,49.304,47.195,41.528,50],
      [229,46.406,42.887,38.514,31],
      [231,41.497,37.561,33.485,7],
      [232,33.54,30.97,26.183,1],
      [232.5,23.648,22.564,16.751,0],
      [233,13.804,13.027,9.419,0],
      [233.3,0,0,0,0],
    ],
    "earX": 39.6,
    "earZ": -10.72454,
    "earWidth": 16.8152,
    "earDepth": 17.82912,
    "earHeight": 34.5602,
    "snoutPower": 4.5,
    "snoutLength": 1.21628,
    "nosePlane": 90.724,
    "noseTilt": 0.0661,
    "noseWidth": 27.9,
    "noseHeight": 28.778,
    "noseY": 197.728,
    "noseDepth": 31.74,
    "headTilt": -0.038,
    "crownY": -4.33312,
    "earSplay": 3.6624,
    "farEarDrop": 2.136,
    "bellyLift": 1.806,
    "palmSpread": 1.62,
    "farStep": 2.044,
    "farArmForward": 13.2352,
    "farArmDrop": 4.176,
    "armUpperReach": 9.344,
    "wristTurn": 0.28385,
    "thumbReach": 8,
    "shinLean": 3.60568,
    "earFarZ": 7.6,
    "earFarScale": 0.60901,
    "tailX": -38.84,
    "eyeAngle": 0.945,
    "eyeY": 196.16,
    "eyeWidth": 6.45,
    "eyeHeight": 7.139,
    "legSpace": 28,
    "legHeight": 0.92206,
    "legZ": -2.84,
    "legWidth": 9.32136,
    "toeAngle": 0.7418,
    "shoeLength": 1.0104,
    "armSpace": 58.74836,
    "armZ": -1.608,
    "armY": 146,
    "armLength": 1.0395,
    "armSpread": 1.085,
    "armWidth": 1.0406,
    "tailZ": -65,
    "tailY": 89.27546,
    "tailRadius": 20.5,
    "yaw": 0.7,
    "pitch": 0.07076,
    "fov": 0.13,
    "zoom": 0.99,
    "tx": 4,
    "ty": -25,
  };
  const TAU = Math.PI * 2;
  function unit(a) {
    const length = Math.hypot(...a) || 1;
    return a.map(x => x / length);
  }
  function smooth(a, b, v) {
    const u = Math.max(0, Math.min(1, (v - a) / (b - a)));
    return u * u * (3 - 2 * u);
  }

  function buildMesh(p) {
    const vertices = [], indices = [], parts = [];
    function triangle(a, b, c) { indices.push(a, b, c); }
    // Weld the azimuth seam and each pole before averaging adjacent triangle normals.
    function surface(rows, sides, point, omit) {
      const rings = [];
      for (let i = 0; i <= rows; i++) {
        const ring = [], count = i === 0 || i === rows ? 1 : sides;
        for (let j = 0; j < count; j++) {
          ring.push(vertices.length / 6);
          vertices.push(...point(i, TAU * j / sides), 0, 0, 0);
        }
        rings.push(ring);
      }
      for (let i = 0; i < rows; i++) {
        const a = rings[i], b = rings[i+1];
        for (let j = 0; j < sides; j++) {
          if (omit && omit(i,j)) continue;
          const k = (j+1) % sides;
          if (a.length > 1) triangle(a[j], a[k], b[j % b.length]);
          if (b.length > 1) triangle(a[k % a.length], b[k], b[j]);
        }
      }
      return rings;
    }
    function part(name, material, pivot, make) {
      const start = indices.length;
      make();
      parts.push({name, material, pivot, start, count: indices.length - start});
    }
    function ball(rows, sides, transform) {
      surface(rows, sides, (i, a) => {
        const h = Math.PI * i / rows, r = Math.sin(h);
        return transform(r * Math.sin(a), -Math.cos(h), r * Math.cos(a));
      });
    }
    function bodyPoint(row, a) {
      const [height, width, back, front, extra] = row;
      const ca = Math.cos(a), x = width * Math.sin(a);
      const z = ca * (ca < 0 ? back : front) + extra * p.snoutLength * Math.pow(Math.max(0, ca), p.snoutPower);
      const dx = (Math.abs(x) - p.earX) / (p.earWidth*(x>0?p.earFarScale:1)), dz = (z - p.earZ - (x>0?p.earFarZ:0)) / p.earDepth;
      const ear = Math.exp(-0.75 * (dx*dx + dz*dz)) * smooth(185, 232, height);
      const tip = x<0 ? -p.earSplay*ear*ear : 0;
      const rise = p.bellyLift*(1-smooth(52,78,height));
      return [x+tip, height + rise + (p.earHeight-(x>0?p.farEarDrop:0))*ear +
        (p.crownY + x*p.headTilt)*smooth(175,231,height), z];
    }
    part('body', 0, [0,0,0], () => {
      // Replace the front patch with a loft into the elliptical nose. Sharing its
      // entire boundary gives the brow, cheeks and underside one smooth skin.
      const sides = 48, flank = 6, lower = 10, upper = 22;
      const rings = surface(p.profile.length-1, sides, (i,a) => bodyPoint(p.profile[i],a),
        (i,j) => i>=lower && i<upper && (j<flank || j>=sides-flank));
      const edge = [], tangents = [];
      const index = (i,j) => rings[i][(j+sides)%sides];
      function edgePoint(i,j,di,dj) {
        const id=index(i,j), outer=index(i+di,j+dj);
        edge.push(id);
        tangents.push(unit([0,1,2].map(k=>vertices[id*6+k]-vertices[outer*6+k])));
      }
      for (let j=-flank; j<flank; j++) edgePoint(lower,j,-1,j===-flank?-1:0);
      for (let i=lower; i<upper; i++) edgePoint(i,flank,i===lower?-1:0,1);
      for (let j=flank; j> -flank; j--) edgePoint(upper,j,1,j===flank?1:0);
      for (let i=upper; i>lower; i--) edgePoint(i,-flank,i===upper?1:0,-1);
      const boundary = edge.map((id,j) => {
        const [x,y,z] = vertices.slice(6*id,6*id+3);
        const a = Math.atan2((y-p.noseY)/p.noseHeight,x/p.noseWidth);
        return {x,y,z,c:Math.cos(a),s:Math.sin(a),direction:tangents[j]};
      });
      let prev=edge;
      function band(points) {
        const next=points.map(pos => {const id=vertices.length/6; vertices.push(...pos,0,0,0); return id;});
        for (let j=0;j<prev.length;j++) {
          const k=(j+1)%prev.length;
          triangle(prev[j],prev[k],next[j % next.length]);
          if (next.length>1) triangle(prev[k],next[k],next[j]);
        }
        prev=next;
      }
      for (let k=1;k<=5;k++) {
        const t=k/5, blend=t*t*(3-2*t);
        band(boundary.map(({x,y,z,c,s,direction}) => {
          const rimX=p.noseWidth*c, rimY=p.noseY+p.noseHeight*s, rimZ=p.nosePlane+p.noseTilt*(rimY-201);
          const tangent=t*(1-t)*(1-t)*Math.hypot(rimX-x,rimY-y,rimZ-z)*0.95;
          return [x+(rimX-x)*blend+direction[0]*tangent,
            y+(rimY-y)*blend+direction[1]*tangent,
            z+(rimZ-z)*blend+direction[2]*tangent-t*t*(1-t)*(rimZ-z)];
        }));
      }
      for (let k=1;k<8;k++) {
        const a=Math.PI*k/16, r=Math.cos(a);
        band(boundary.map(({c,s}) => {
          const y=p.noseY+p.noseHeight*s*r;
          return [p.noseWidth*c*r,y,p.nosePlane+p.noseTilt*(y-201)+p.noseDepth*Math.sin(a)];
        }));
      }
      band([[0,p.noseY,p.nosePlane+p.noseTilt*(p.noseY-201)+p.noseDepth]]);
      // Relax the cheek/brow join across its shared edges. Inverse edge lengths
      // prevent the closely spaced crown rings from pulling the long cheek arcs.
      const neighbours=new Map();
      function connect(a,b) {
        if (!neighbours.has(a)) neighbours.set(a,new Set());
        neighbours.get(a).add(b);
      }
      for (let i=0;i<indices.length;i+=3) {
        const a=indices[i], b=indices[i+1], c=indices[i+2];
        connect(a,b); connect(a,c); connect(b,a); connect(b,c); connect(c,a); connect(c,b);
      }
      const smoothVertices=[];
      for (const [id,adjacent] of neighbours) {
        const i=6*id, x=vertices[i], y=vertices[i+1], z=vertices[i+2];
        const amount=smooth(15,38,z)*(1-smooth(p.nosePlane-12,p.nosePlane,z))*
          (1-smooth(46,55,Math.abs(x)))*smooth(143,161,y)*(1-smooth(228,236,y));
        if (amount) smoothVertices.push({i,amount,adjacent:[...adjacent].map(k=>6*k)});
      }
      for (let pass=0;pass<8;pass++) {
        const before=vertices.slice();
        for (const {i,amount,adjacent} of smoothVertices) {
          let dx=0,dy=0,dz=0,weight=0;
          for (const k of adjacent) {
            const x=before[k]-before[i], y=before[k+1]-before[i+1], z=before[k+2]-before[i+2];
            const w=1/Math.max(0.5,Math.hypot(x,y,z));
            dx+=w*x;dy+=w*y;dz+=w*z;weight+=w;
          }
          vertices[i]+=0.66*amount*dx/weight;
          vertices[i+1]+=0.66*amount*dy/weight;
          vertices[i+2]+=0.66*amount*dz/weight;
        }
      }
    });
    part('tail', 1, [p.tailX,p.tailY,p.tailZ+12], () => ball(9, 18, (x,y,z) =>
      [p.tailX+x*p.tailRadius, p.tailY + y*p.tailRadius, p.tailZ + z*p.tailRadius]));
    for (const side of [-1, 1]) {
      const y = p.eyeY;
      const hi = p.profile.findIndex(row => row[0] > y);
      const lo = p.profile[hi-1], mix = (y - lo[0]) / (p.profile[hi][0] - lo[0]);
      const row = lo.map((n,k) => n + (p.profile[hi][k] - n) * mix);
      const angle = side*p.eyeAngle, center = bodyPoint(row, angle);
      const left = bodyPoint(row, angle-0.002), right = bodyPoint(row, angle+0.002);
      const tangent = unit([right[0]-left[0], 0, right[2]-left[2]]);
      part('eye', 2, center, () => ball(7, 14, (x,y,z) => [
        center[0] + tangent[0]*x*p.eyeWidth - tangent[2]*(z*2.7+0.4),
        center[1] + y*p.eyeHeight,
        center[2] + tangent[2]*x*p.eyeWidth + tangent[0]*(z*2.7+0.4)
      ]));
      const hip = [side*p.legSpace,60*p.legHeight,p.legZ+(side>0?p.farStep:0)];
      // Sole, toe box and shin share a continuous surface. The feet turn slightly out.
      const boot = [[0,0,0,7],[1,9,13,7],[3,12.7,18,7],[7,14,20,7],
        [11,13.8,20,7],[15,12,17,6],[18,9.8,12,3],[20,9.3,9.5,1],[24,9,9,0],
        [48,9.2,9.4,0],[62,9.5,9.5,0],[64,0,0,0]];
      part('leg'+side, 2, hip, () => surface(boot.length-1, 18, (i,a) => {
        const [h,w,d,offset] = boot[i], turn = side*p.toeAngle;
        const x = Math.sin(a)*w*p.legWidth/9.2, z = (Math.cos(a)*d + offset)*p.shoeLength;
        return [hip[0] - side*p.shinLean*smooth(15,62,h) + x*Math.cos(turn) + z*Math.sin(turn), h*p.legHeight, hip[2] - x*Math.sin(turn) + z*Math.cos(turn)];
      }));
      const shoulder = [side*p.armSpace,p.armY-(side>0?p.farArmDrop:0),p.armZ];
      // Shoulder to palm and three tapered fingertips, in shoulder-local coordinates.
      const sleeve = [[-69,17,-1,0],[-68,17,-1,4.4],[-65,17,-1,6.3],[-59,17,-2,7.5],
        [-53,16,-3,7.4],[-48,15.7,-4.5,6.8],[-40,15,-6,6.6],[-28,13,-6.5,6.7],
        [-17,9.3,-5.6,7.1],[-8,5.6,-3.5,7.4],[-2,2,-1.5,6.7],[2,0,0,4.6],[4,0,0,0]];
      function armPoint(x,y,z) {
        const forearm=smooth(30,63,-y), twist=-side*p.wristTurn*forearm;
        const axis=side*17*p.armSpread, lateral=side*x*p.armSpread-axis;
        const reach=side>0?p.farArmForward*smooth(-2,65,-y)+p.armUpperReach*(1-forearm):0;
        return [shoulder[0]+axis+lateral*Math.cos(twist)+z*Math.sin(twist)+side*p.palmSpread*smooth(44,67,-y),
          shoulder[1]+y*p.armLength, shoulder[2]+z*Math.cos(twist)-lateral*Math.sin(twist)+reach];
      }
      part('arm'+side, 2, shoulder, () => {
        surface(sleeve.length-1, 14, (i,a) => {
          const [h,x,z,r] = sleeve[i];
          return armPoint(x + side*r*Math.sin(a)*p.armWidth, h, z + 1.04*r*Math.cos(a)*p.armWidth);
        });
        for (const [x,y,z,rx,ry,rz,tilt] of [[17,-66,-4,4,7.2,4,-0.12],[18,-66.5,2,4,7.5,3.8,0.1],[12.8,-59.4,p.thumbReach,3.8,9.3,3.8,-0.55]]) {
          ball(6, 10, (u,v,w) => armPoint(x+side*rx*u, y+ry*v*Math.cos(tilt)-rz*w*Math.sin(tilt), z+ry*v*Math.sin(tilt)+rz*w*Math.cos(tilt)));
        }
      });
    }
    for (let i=0;i<indices.length;i+=3) {
      const a=indices[i], b=indices[i+1], c=indices[i+2];
      const ia = a * 6, ib = b * 6, ic = c * 6;
      const ux = vertices[ib] - vertices[ia], uy = vertices[ib+1] - vertices[ia+1], uz = vertices[ib+2] - vertices[ia+2];
      const vx = vertices[ic] - vertices[ia], vy = vertices[ic+1] - vertices[ia+1], vz = vertices[ic+2] - vertices[ia+2];
      const nx = uy*vz - uz*vy, ny = uz*vx - ux*vz, nz = ux*vy - uy*vx;
      for (const offset of [ia, ib, ic]) {
        vertices[offset+3] += nx; vertices[offset+4] += ny; vertices[offset+5] += nz;
      }
    }
    for (let i = 3; i < vertices.length; i += 6) {
      const len = Math.hypot(vertices[i],vertices[i+1],vertices[i+2]) || 1;
      vertices[i] /= len; vertices[i+1] /= len; vertices[i+2] /= len;
    }
    return {vertices: new Float32Array(vertices), indices: new Uint16Array(indices), parts};
  }

  // Camera-space softbox lighting. The nose boundary is a plane through the muzzle,
  // as in the side elevation. All lighting and contact shading follow the surface.
  const VS = `
    attribute vec3 position, normal;
    uniform vec3 pivot;
    uniform vec4 motion; // joint angle, body lean, vertical stretch, lift
    uniform vec2 camera, offset, frame;
    uniform float lens;
    varying vec3 N, P, V;
    vec3 rotX(vec3 p,float a) {float s=sin(a), c=cos(a);return vec3(p.x,c*p.y-s*p.z,s*p.y+c*p.z);}
    vec3 rotY(vec3 p,float a) {float s=sin(a), c=cos(a);return vec3(c*p.x+s*p.z,p.y,-s*p.x+c*p.z);}
    void main() {
      P=position;
      vec3 q=pivot+rotX(position-pivot,motion.x);
      q.y*=motion.z;
      q=rotX(q,motion.y);
      q.y+=motion.w-130.0;
      V=rotX(rotY(q,camera.x),camera.y);
      vec3 n=rotX(normal,motion.x); n.y/=motion.z;
      N=rotX(rotY(rotX(n,motion.y),camera.x),camera.y);
      float w=1.0-lens*V.z;
      gl_Position=vec4((V.xy+offset*w)*frame,-V.z*0.002,w);
    }`;
  // Low-order spherical harmonics for the diffuse studio illumination, followed
  // by contact occlusion. The ink adds two broad softbox reflections.
  const FUR_LIGHT = [0.87812, 0.01110, 0.06096, 0.05936, -0.01605, 0.00468, 0.07114, -0.01986, -0.00910, 0.03179, -0.16465, -0.16942, -0.29281, -0.20149];
  const INK_LIGHT = [0.02260, 0.02151, 0.02843, 0.03751, 0.18000, 0.05380, 0.06730, 0.05233, -0.06073];
  const NOSE_LIGHT = [0.09572, 0.03636, 0.04502, -0.03708, 0.18000, 0.15855, 0.03672, 0.00000, -0.03000];
  function coefficients(values,a,b) { return values.slice(a,b).map(v=>v.toFixed(5)).join(','); }
  const FS = `
    precision highp float;
    varying vec3 N,P,V;
    uniform float material;
    uniform vec2 noseCut;
    void main() {
      vec3 n=normalize(N);
      float seam=P.z-(noseCut.x+noseCut.y*(P.y-201.0));
      float ink=material>1.5?1.0:(material<0.5?smoothstep(-0.45,0.45,seam):0.0);
      vec3 d=(P-vec3(0.0,157.0,59.0))/vec3(40.0,24.0,33.0);
      vec3 arm=(vec3(abs(P.x),P.y,P.z)-vec3(64.0,102.0,-3.0))/vec3(16.0,48.0,22.0);
      vec3 contact=vec3(exp(-dot(d,d)),exp(-dot(arm,arm)),0.0);
      if(material>0.5) {
        vec3 joint=(P-vec3(-31.0,88.0,-48.0))/vec3(26.0,23.0,24.0);
        contact=vec3(0.0,0.0,exp(-dot(joint,joint)));
      }
      float rim=pow(1.0-min(abs(n.z),1.0),3.0);
      float baseAO=material<0.5?1.0-smoothstep(51.0,86.0,P.y):0.0;
      float fur=${FUR_LIGHT[0].toFixed(5)}+dot(vec3(${coefficients(FUR_LIGHT,1,4)}),n)
        +dot(vec3(${coefficients(FUR_LIGHT,4,7)}),n.xyz*n.yzx)
        +dot(vec3(${coefficients(FUR_LIGHT,7,10)}),vec3(n.x*n.x-n.y*n.y,3.0*n.z*n.z-1.0,rim))
        +dot(vec3(${coefficients(FUR_LIGHT,10,13)}),contact)+baseAO*${FUR_LIGHT[13].toFixed(5)};
      float spec=pow(max(0.0,dot(n,vec3(0.43,0.48,0.765))),9.0);
      float fill=pow(max(0.0,dot(n,vec3(-0.61,0.46,0.645))),8.0);
      float strip=pow(max(0.0,dot(normalize(n.xz+vec2(0.00001)),vec2(0.63,0.777))),14.0);
      float jointAO=material>1.5?exp(-pow(abs(P.y-53.0)/15.0,2.0)):0.0;
      float dark;
      if(material<0.5) {
        dark=${NOSE_LIGHT[0].toFixed(5)}+dot(vec3(${coefficients(NOSE_LIGHT,1,4)}),n)
          +dot(vec3(${coefficients(NOSE_LIGHT,4,7)}),vec3(rim,spec,fill))
          +${NOSE_LIGHT[7].toFixed(5)}*strip;
      } else {
        dark=${INK_LIGHT[0].toFixed(5)}+dot(vec3(${coefficients(INK_LIGHT,1,4)}),n)
          +dot(vec3(${coefficients(INK_LIGHT,4,7)}),vec3(rim,spec,fill))
          +dot(vec2(${coefficients(INK_LIGHT,7,9)}),vec2(strip,jointAO));
      }
      gl_FragColor=vec4(vec3(mix(clamp(fur,0.0,0.985),max(dark,0.014),ink)),1.0);
    }`;

  function createRenderer(gl, params) {
    const program = gl.createProgram(), shaders = [], buffers = [];
    try {
      for (const [type,source] of [[gl.VERTEX_SHADER,VS],[gl.FRAGMENT_SHADER,FS]]) {
        const shader = gl.createShader(type);
        shaders.push(shader);
        gl.shaderSource(shader,source); gl.compileShader(shader);
        if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
        gl.attachShader(program,shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
      buffers.push(gl.createBuffer(), gl.createBuffer());
    } catch (error) {
      gl.deleteProgram(program);
      throw error;
    } finally {
      shaders.forEach(s => gl.deleteShader(s));
    }
    const u = {};
    for (const key of ['pivot','motion','camera','offset','frame','lens','material','noseCut']) u[key] = gl.getUniformLocation(program,key);
    const position = gl.getAttribLocation(program,'position'), normal = gl.getAttribLocation(program,'normal');
    let model;
    function upload(p) {
      const mesh = buildMesh(p);
      gl.bindBuffer(gl.ARRAY_BUFFER,buffers[0]);
      gl.bufferData(gl.ARRAY_BUFFER,mesh.vertices,gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,buffers[1]);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,mesh.indices,gl.STATIC_DRAW);
      model = mesh;
    }
    upload(params);
    function draw(p, pose, width, height) {
      gl.useProgram(program);
      gl.viewport(0,0,width,height);
      gl.enable(gl.DEPTH_TEST);
      gl.clearColor(0,0,0,0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.bindBuffer(gl.ARRAY_BUFFER,buffers[0]);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,buffers[1]);
      gl.enableVertexAttribArray(position); gl.vertexAttribPointer(position,3,gl.FLOAT,false,24,0);
      gl.enableVertexAttribArray(normal); gl.vertexAttribPointer(normal,3,gl.FLOAT,false,24,12);
      const scale = Math.min(width,height)/320*p.zoom;
      gl.uniform2f(u.frame,2*scale/width,2*scale/height);
      gl.uniform1f(u.lens,p.zoom*Math.tan(p.fov/2)/160);
      gl.uniform2f(u.offset,p.tx,p.ty);
      gl.uniform2f(u.camera,p.yaw+pose.yaw,p.pitch);
      gl.uniform2f(u.noseCut,p.nosePlane,p.noseTilt);
      for (const part of model.parts) {
        gl.uniform3fv(u.pivot,part.pivot);
        gl.uniform4f(u.motion,pose[part.name] || 0,pose.lean,pose.stretch,pose.lift);
        gl.uniform1f(u.material,part.material);
        gl.drawElements(gl.TRIANGLES,part.count,gl.UNSIGNED_SHORT,2*part.start);
      }
    }
    return {draw,upload,triangles:model.indices.length/3,dispose() {
      gl.useProgram(null); buffers.forEach(b => gl.deleteBuffer(b)); gl.deleteProgram(program);
    }};
  }

  function rest() {
    return {yaw:0,lean:0,stretch:1,lift:0,tail:0,'arm-1':0,arm1:0,'leg-1':0,leg1:0};
  }
  function poseAt(state,t) {
    const p = rest(), s = Math.sin;
    if (state === 'idle') {
      const breath = s(t*TAU/4.8);
      p.stretch += 0.006*breath;
      p.yaw = 0.013*s(t*TAU/6.4);
      p['arm-1'] = 0.034*breath; p.arm1 = -0.026*breath;
      p.tail = breath*0.055;
    } else if (state === 'sniff') {
      const inhale = (1-Math.cos(t*6.8))/2;
      p.lean = 0.032*inhale; p.stretch += 0.023*inhale;
      p.yaw = 0.046*s(t*3.4); p['arm-1'] = p.arm1 = -0.095*inhale;
    } else if (state === 'run') {
      const step = s(t*9);
      p.lift = 4.3*step*step; p.lean = 0.035*step*step;
      p['leg-1'] = -0.32*step; p.leg1 = -p['leg-1'];
      p['arm-1'] = 0.32*step; p.arm1 = -p['arm-1']; p.tail = 0.13*step;
    } else if (state === 'land' && t < 0.86) {
      if (t < 0.16) p.stretch -= 0.037*s(Math.PI*t/0.16);
      else if (t < 0.62) {
        const arc = s(Math.PI*(t-0.16)/0.46);
        p.lift = 15*arc; p.stretch += 0.014*arc; p['arm-1'] = p.arm1 = -0.28*arc;
      } else p.stretch -= 0.052*s(Math.PI*(t-0.62)/0.24);
    }
    return p;
  }

  const contextOptions = {alpha:true, antialias:true, premultipliedAlpha:true};
  function contextFor(canvas) {
    return canvas.getContext('webgl',contextOptions) || canvas.getContext('experimental-webgl',contextOptions);
  }
  let supportCache;
  function supported() {
    if (supportCache === undefined) {
      try {
        const gl = contextFor(document.createElement('canvas'));
        supportCache = !!gl;
        if (gl) gl.getExtension('WEBGL_lose_context')?.loseContext();
      } catch (_) { supportCache = false; }
    }
    return supportCache;
  }

  function mount(canvas, opts = {}) {
    opts = opts || {};
    const poster = opts.poster;
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)') || {matches:false};
    const layers = [canvas,poster].filter(Boolean);
    const saved = layers.map(el => [el.style.opacity,el.style.transition,el.hidden]);
    let state = STATES.includes(opts.state) ? opts.state : 'idle';
    let renderer, gl, raf = 0, visible = true, alive = true, shown = false;
    let elapsed = 0, hold = 0, lastTime = null, pose = rest(), from = rest();
    let observer, resizeObserver, ungroup;
    function groupLayers() {
      const parent = canvas.parentElement;
      if (!poster || poster.parentElement !== parent || parent?.children.length !== 2 ||
          !window.CSS?.supports('mix-blend-mode','plus-lighter')) return;
      const bg = getComputedStyle(parent);
      if (bg.backgroundImage !== 'none' || bg.backgroundColor !== 'rgba(0, 0, 0, 0)') return;
      // Add coverage within the transparent pair. Ordinary source-over mixing
      // drops two half-opaque silhouettes to 75% coverage at the midpoint.
      const values = [parent.style.isolation,canvas.style.mixBlendMode,poster.style.mixBlendMode];
      parent.style.isolation = 'isolate';
      canvas.style.mixBlendMode = poster.style.mixBlendMode = 'plus-lighter';
      ungroup = () => {
        [parent.style.isolation,canvas.style.mixBlendMode,poster.style.mixBlendMode] = values;
        ungroup = null;
      };
    }
    function resetLayers() {
      ungroup?.();
      shown = false;
      canvas.style.transition = 'none'; canvas.style.opacity = '0';
      if (poster) {
        poster.style.transition = 'none'; poster.style.opacity = '1'; poster.hidden = false;
      }
    }
    function reveal() {
      shown = true;
      groupLayers();
      // Commit the initial zero-opacity frame before starting both CSS transitions.
      void canvas.offsetWidth;
      canvas.style.transition = poster ? 'opacity 240ms linear' : 'none';
      canvas.style.opacity = '1';
      if (poster) {
        poster.style.transition = 'opacity 240ms linear'; poster.style.opacity = '0';
        // The first GPU submission can stall the main thread. A wall-clock timer
        // could hide the GIF before the compositor even presents the first blend.
        if (poster.getAnimations && !poster.getAnimations().length && getComputedStyle(poster).opacity === '0') {
          poster.hidden = true; ungroup?.();
        }
      }
    }
    function allowed() { return alive && visible && !document.hidden && !media.matches && renderer; }
    function stop() { cancelAnimationFrame(raf); raf = 0; lastTime = null; }
    function kick() { if (allowed() && !raf) raf = requestAnimationFrame(frame); }
    function frame(timestamp) {
      raf = 0;
      if (!allowed()) return;
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) { lastTime = null; return; }
      const dt = lastTime === null ? 0 : Math.min(0.08,(timestamp-lastTime)/1000);
      // Even a mount requested mid-run crossfades against the registered idle pose.
      elapsed += Math.max(0,dt-hold);
      hold = Math.max(0,hold-dt);
      lastTime = timestamp;
      const dpr = Math.min(2,window.devicePixelRatio || 1);
      const width = Math.max(1,Math.round(w*dpr)), height = Math.max(1,Math.round(h*dpr));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      pose = poseAt(state,state === 'idle' ? Math.max(0,elapsed-0.18) : elapsed);
      const blend = smooth(0,0.18,elapsed);
      for (const key in pose) pose[key] = from[key]*(1-blend) + pose[key]*blend;
      renderer.draw(FIT,pose,width,height);
      if (gl.isContextLost()) return;
      if (!shown) { gl.flush(); reveal(); }
      if (state === 'land' && elapsed >= 0.86) setState('idle');
      kick();
    }
    function init() {
      resetLayers();
      if (!alive) return;
      if (media.matches) { if (poster) canvas.hidden = true; return; }
      if (!renderer) {
        try {
          gl = contextFor(canvas);
          if (!gl || gl.isContextLost()) return;
          renderer = createRenderer(gl,FIT);
        } catch (_) { return; }
      }
      canvas.hidden = false;
      elapsed = 0; hold = poster ? 0.24 : 0; lastTime = null; from = rest(); pose = rest();
      kick();
    }
    function visibility() { if (allowed()) kick(); else stop(); }
    function motionChanged() { stop(); init(); }
    function lost(event) { event.preventDefault(); stop(); renderer = null; resetLayers(); }
    function setState(next) {
      if (!STATES.includes(next)) next = 'idle';
      if (next === state && next !== 'land') return;
      from = {...pose}; elapsed = 0; state = next; lastTime = null; kick();
    }
    function faded(event) {
      if (event.target === poster && event.propertyName === 'opacity' && shown) {
        poster.hidden = true; ungroup?.();
      }
    }
    poster?.addEventListener('transitionend',faded);
    canvas.addEventListener('webglcontextlost',lost);
    canvas.addEventListener('webglcontextrestored',init);
    document.addEventListener('visibilitychange',visibility);
    if (media.addEventListener) media.addEventListener('change',motionChanged);
    else media.addListener?.(motionChanged);
    if (typeof IntersectionObserver !== 'undefined') {
      visible = false;
      observer = new IntersectionObserver(entries => { visible = entries[entries.length-1].isIntersecting; visibility(); });
      observer.observe(canvas);
    }
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(kick);
      resizeObserver.observe(canvas);
    } else window.addEventListener('resize',kick);
    init();
    const api = {setState,getState:() => state,get triangles() { return renderer?.triangles || 0; },destroy() {
      if (!alive) return;
      alive = false; stop(); ungroup?.();
      poster?.removeEventListener('transitionend',faded);
      observer?.disconnect(); resizeObserver?.disconnect();
      window.removeEventListener('resize',kick);
      document.removeEventListener('visibilitychange',visibility);
      if (media.removeEventListener) media.removeEventListener('change',motionChanged);
      else media.removeListener?.(motionChanged);
      canvas.removeEventListener('webglcontextlost',lost);
      canvas.removeEventListener('webglcontextrestored',init);
      if (renderer) { renderer.dispose(); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); }
      layers.forEach((el,i) => { [el.style.opacity,el.style.transition,el.hidden] = saved[i]; });
    }};
    // Legacy callers without a poster use a falsy result to select their own image.
    if (!poster && !renderer) { api.destroy(); return null; }
    return api;
  }
  return {mount,supported,STATES};
});

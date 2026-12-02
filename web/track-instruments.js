/* Track-only driver inputs and VN300 vehicle axes. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SRTTrackInstruments = api;
})(globalThis, function () {
  'use strict';
  const DEFAULT_SCALE = {min: 10, max: 1000};
  const SCALE_KEY = 'srt-track-brake-scale';
  const finite = Number.isFinite;
  const attitudeFields = ['Yaw', 'Pitch', 'Roll'].map(axis =>
    [axis + '_deg', 'Common_YPR_' + axis + '_deg', 'Attitude_YPR_' + axis + '_deg']);
  const radians = degrees => degrees * Math.PI / 180;
  const display = (value, decimals, unit) => {
    if (!finite(value)) return '—';
    const rounded = value.toFixed(decimals);
    return (Number(rounded) === 0 ? (0).toFixed(decimals) : rounded) + unit;
  };
  const text = (el, value) => {if (el.textContent !== value) el.textContent = value;};
  const WHEELS = [['FL', .85, -.76], ['FR', .85, .76], ['RL', -.8, -.76], ['RR', -.8, .76]];
  const DEMO_TIRE_RADIUS_M = .235;
  // Only the frame and aero came from CAD. Axle and tire placements are illustrative.
  const CAD_WHEELS = [[.75,-.56],[.75,.56],[-.8,-.56],[-.8,.56]];
  const damp = (from, to, seconds, timeConstant) => from + (to - from) * -Math.expm1(-seconds / timeConstant);
  const angleDelta = (from, to) => ((to - from + 180) % 360 + 360) % 360 - 180;

  function steadyReading(value, previous, jitter, deadband) {
    if (!finite(value)) return undefined;
    if (Math.abs(value) <= deadband * (previous === 0 ? 1.4 : 1)) return 0;
    if (finite(previous) && previous !== 0 && Math.abs(value - previous) <= jitter) return previous;
    return value;
  }

  function validScale({min, max} = {}) {
    return finite(min) && finite(max) && min >= 0 && max > min;
  }
  function fill(value, min, max) {
    return finite(value) ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
  }
  function field(fields, ...names) {
    return names.map(name => fields[name]).find(finite);
  }
  function decodedSignal(signal, busState, freshnessLimit) {
    if (busState !== 'Live') return {state: busState};
    if (!signal) return {state: 'Unavailable'};
    if (!finite(signal.age_s) || signal.age_s < 0) return {state: 'Invalid'};
    if (signal.age_s >= freshnessLimit) return {state: 'Stale'};
    if (!finite(signal.value)) return {state: 'Invalid'};
    return {state: 'Live', value: signal.value};
  }
  const issue = (reason, tone = 'danger') => ({reason, tone});

  function deviceWarning(device, state) {
    switch (state) {
      case 'Offline': return issue('Logger offline');
      case 'Disabled': return issue(device + ' disabled');
      case 'Disconnected': return issue(device + ' disconnected');
      case 'Error': return issue(device + ' error', 'caution');
      case 'Invalid': return issue('Invalid ' + device + ' data', 'caution');
      case 'Stale': return issue('Stale ' + device + ' data', 'caution');
      case 'Inactive': return issue('No ' + device + ' stream');
      default: return issue('No ' + device + ' data');
    }
  }

  function vnWarning(label, state, replaying, present) {
    if (replaying || state === 'Live' || state === 'Unavailable') {
      return present ? issue('Invalid ' + label, 'caution') : issue('Missing ' + label + (replaying ? ' in .ld' : ''));
    }
    return deviceWarning('VN-300', state);
  }

  function canWarning(d, key, label, state) {
    if (state === 'Live') return;
    const sample = d.track_can?.[key];
    if (d.replaying) return sample ? issue('Invalid .ld sample', 'caution') : issue('Missing CAN channel in .ld');
    if (!d.can && state !== 'Offline') return issue('No CAN adapter data');
    if (state === 'Unavailable') return issue('Missing ' + label.toLowerCase() + ' CAN channel');
    if (state === 'Invalid' && sample) return sample.invalid_unit ? issue(
      'CAN unit mismatch (' + (sample.source_unit || 'unitless') + ' → ' + sample.invalid_unit + ')', 'caution') :
      issue('Invalid CAN sample', 'caution');
    if (state === 'Stale' && sample) return issue('Stale CAN sample', 'caution');
    return deviceWarning('CAN', state);
  }

  function warningView(doc) {
    const view = doc.defaultView, tooltip = doc.getElementById('trackWarningTooltip');
    let active;
    function hide() {active = null; tooltip.hidden = true;}
    function show(marker) {
      if (marker.hidden) return;
      active = marker;
      text(tooltip, marker.dataset.reason);
      tooltip.hidden = false;
      const {left, top, bottom} = marker.getBoundingClientRect();
      const {width, height} = tooltip.getBoundingClientRect();
      tooltip.style.left = Math.max(8, Math.min(left, view.innerWidth - width - 8)) + 'px';
      tooltip.style.top = (bottom + height + 8 <= view.innerHeight ? bottom + 6 : Math.max(8, top - height - 6)) + 'px';
    }
    for (const marker of doc.querySelectorAll('.reading-warning')) {
      marker.setAttribute('role', 'img');
      marker.addEventListener('mouseenter', () => show(marker));
      marker.addEventListener('mouseleave', () => {if (active === marker && !marker.matches(':focus-visible')) hide();});
      marker.addEventListener('focus', () => show(marker));
      marker.addEventListener('blur', () => {if (active === marker) hide();});
      marker.addEventListener('keydown', event => {if (event.key === 'Escape' && active === marker) hide();});
    }
    view.addEventListener('scroll', hide, {passive:true});
    view.addEventListener('resize', hide);
    return (id, diagnosis) => {
      const marker = doc.getElementById(id + 'Warning');
      const reason = diagnosis?.reason || '';
      if (reason) {
        const changed = marker.dataset.reason !== reason;
        marker.dataset.reason = reason;
        marker.dataset.tone = diagnosis.tone;
        if (changed) marker.setAttribute('aria-label', reason);
        marker.hidden = false;
        if (active === marker && changed) show(marker);
      } else {
        if (active === marker) hide();
        marker.hidden = true;
      }
    };
  }
  function motion(fields) {
    const angles = attitudeFields.map(names => field(fields, ...names));
    const linear = ['X', 'Y', 'Z'].map(axis => fields['Attitude_LinBodyAcc_' + axis + '_mps2']);
    const hasLinear = linear.every(finite);
    return {
      angles,
      yawRate: field(fields, 'Imu_AngularRate_Z_rps', 'Common_AngularRate_Z_rps', 'Common_Imu_Gyro_Z_rps', 'Gyro_Z_rps'),
      acceleration: hasLinear ? linear.map(value => value / 9.80665) : [fields.Longitudinal_G, fields.Lateral_G, fields.Vertical_G],
      accelerationLabel: hasLinear ? 'Linear acceleration' : 'Body acceleration',
    };
  }
  function gpsCourse(fields) {
    const north = field(fields, 'Vel_N_mps', 'Common_VelNed_N_mps', 'Ins_VelNed_N_mps');
    const east = field(fields, 'Vel_E_mps', 'Common_VelNed_E_mps', 'Ins_VelNed_E_mps');
    const fix = field(fields, 'Gnss1Fix', 'GpsFix');
    const uncertainty = field(fields, 'VelUncertainty_mps', 'Ins_VelU_mps');
    const speed = Math.hypot(north, east);
    if (!finite(speed) || speed < 1.5 || (finite(fix) && fix < 2) ||
        (finite(uncertainty) && uncertainty > speed * .4)) return undefined;
    return Math.atan2(east, north) * 180 / Math.PI;
  }
  function rotateBody([yaw, pitch, roll]) {
    const [cy, cp, cr] = [yaw, pitch, roll].map(angle => Math.cos(radians(angle)));
    const [sy, sp, sr] = [yaw, pitch, roll].map(angle => Math.sin(radians(angle)));
    return ([x,y,z]) => {
      const right = cr*y - sr*z, down = sr*y + cr*z;
      const north = cp*x + sp*down;
      return [cy*north - sy*right, sy*north + cy*right, -sp*x + cp*down];
    };
  }

  function wheelMotion(fields, steering, yawRate, can, canState, limit, radii) {
    const horizontal = [fields.Vel_N_mps,fields.Vel_E_mps].every(finite) ?
      Math.hypot(fields.Vel_N_mps, fields.Vel_E_mps) : undefined;
    const ground = finite(horizontal) ? horizontal :
      field(fields, 'Speed_mps') ?? (finite(fields.Speed_mph) ? fields.Speed_mph * .44704 : undefined);
    const speeds = WHEELS.map(([corner]) => {
      const {value} = decodedSignal(can?.['wheel' + corner], canState, limit);
      const ceiling = finite(ground) ? Math.min(100, Math.abs(ground) * 2 + 8) : 100;
      return finite(value) && value >= 0 && value <= ceiling ? value : undefined;
    });
    const moving = finite(ground) && Math.abs(ground) > 3;
    const usableCan = !moving || speeds.some(speed => speed >= Math.abs(ground) * .4);
    const rates = speeds.map((speed, i) => {
      const usable = usableCan && finite(speed) && (!moving || speed >= Math.abs(ground) * .2 || fields.Longitudinal_G < -.3);
      const velocity = usable ? speed : ground ?? 0;
      const radius = finite(radii?.[i]) && radii[i] > 0 ? radii[i] : DEMO_TIRE_RADIUS_M;
      return Math.abs(velocity) < .15 ? 0 : velocity / (2 * Math.PI * radius);
    });
    // The drawing uses an illustrative steering ratio and a 1.55 m wheelbase.
    const yawEstimate = finite(ground) && Math.abs(ground) >= 2 && finite(yawRate);
    const steerDegrees = finite(steering) ? steering / 4 : yawEstimate ? Math.atan(1.55 * yawRate / ground) * 180 / Math.PI : 0;
    return {rates, steer: Math.max(-35, Math.min(35, steerDegrees))};
  }

  // Original open-wheel diagram in VN300 body coordinates (forward, right, down).
  function box([x0,x1], [y0,y1], [z0,z1], color) {
    const points = [[x0,y0,z0],[x1,y0,z0],[x1,y1,z0],[x0,y1,z0],
                    [x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]];
    return [[0,1,2,3],[4,5,6,7],[0,4,5,1],[3,2,6,7],[0,3,7,4],[1,5,6,2]]
      .map((indices, index) => ({points: indices.map(i => points[i]), fill: index === 0 ? color[0] : color[1]}));
  }
  function wheel(x, y, spin, steer, down = -.025, rate = 0) {
    const cos = Math.cos(radians(steer)), sin = Math.sin(radians(steer));
    const vertex = (angle, side, radius) => {
      const forward = radius * Math.cos(angle), right = side * .105;
      return [x + cos * forward - sin * right, y + sin * forward + cos * right, down + radius * Math.sin(angle)];
    };
    const ring = side => Array.from({length: 20}, (_, i) => {
      return vertex(i * Math.PI / 10, side, DEMO_TIRE_RADIUS_M);
    });
    const a = ring(-1), b = ring(1);
    const marks = [-1.015, 1.015].map(side => ({
      points:[vertex(spin - .15, side, .18), vertex(spin + .15, side, .18),
        vertex(spin + .4, side, .045), vertex(spin - .4, side, .045)],
      // Reduce contrast at high speed so a wheel near the frame rate does not appear to reverse.
      fill:Math.abs(rate) < 16 ? '#bcc5c7' : Math.abs(rate) < 23 ? '#77858e' : '#464f55',
    }));
    return [{points:a,fill:'#464f55'}, {points:b,fill:'#464f55'}, ...marks, ...a.map((start, i) => {
      const j = (i+1)%a.length;
      return {points:[start,a[j],b[j],b[i]],fill:'#22292d'};
    })];
  }
  const mesh = [
    ...box([-1.05,.68],[-.29,.29],[-.19,.08],['#a0adb1','#62737c']),
    ...box([.38,1.37],[-.135,.135],[-.24,.015],['#ad4449','#71333a']),
    ...box([1.13,1.43],[-.67,.67],[-.105,-.02],['#b8444d','#783239']),
    ...box([-1.37,-1.08],[-.60,.60],[-.49,-.41],['#b8444d','#783239']),
    ...box([-1.24,-1.15],[-.13,.13],[-.45,-.10],['#52626b','#435158']),
    ...box([-.35,.20],[-.17,.17],[-.30,-.18],['#343d42','#293238']),
    ...[-.55,.55].flatMap(y => box([-.71,.28],[y-.14,y+.14],[-.19,.015],['#bcc5c7','#687b85'])),
  ];
  // View from 40° above the horizontal, with north at the top.
  const groundScale = Math.sin(radians(40));
  const heightScale = Math.cos(radians(40));
  const camera = ([north,east,down]) => [east, -groundScale * north + heightScale * down,
    heightScale * north + groundScale * down];
  // Frame the car consistently as it turns, and make space for larger pitch and roll.
  const yawEnvelope = mesh.flatMap(face => face.points.map(([x,y,z]) => [Math.hypot(x,y), Math.abs(z)]))
    .concat(WHEELS.map(([,x,y]) => [Math.hypot(x,y) + Math.hypot(.235,.11), .26]));
  const levelWidth = Math.max(...yawEnvelope.map(([radius]) => radius));
  const levelHeight = Math.max(...yawEnvelope.map(([radius,height]) => groundScale * radius + heightScale * height));
  const diagramPadding = 12;

  // SRT1 triangles have 10-byte vertices: forward/right/down int16 mm, RGB and a pad byte.
  const cadStride = 10;
  function cadRenderer(doc, body) {
    const stride = cadStride;
    const surface = doc.createElement('canvas');
    const gl = surface.getContext('webgl', {antialias:true, depth:true});
    if (!gl) return;
    const program = gl.createProgram();
    const shaders = [
      [gl.VERTEX_SHADER, `
        attribute vec3 position;
        attribute vec3 rgb;
        uniform mat3 projection;
        varying vec3 color;
        void main() {
          color = rgb;
          gl_Position = vec4(projection * position * 0.001, 1.0);
        }`],
      [gl.FRAGMENT_SHADER, `
        precision mediump float;
        varying vec3 color;
        void main() { gl_FragColor = vec4(color, 1.0); }`],
    ];
    for (const [type, source] of shaders) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);
    const position = gl.getAttribLocation(program, 'position'), rgb = gl.getAttribLocation(program, 'rgb');
    const projection = gl.getUniformLocation(program, 'projection');
    gl.enableVertexAttribArray(position);
    gl.enableVertexAttribArray(rgb);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    const bodyBuffer = gl.createBuffer(), wheelBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, bodyBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, body, gl.STATIC_DRAW);
    function triangles(buffer, count) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.vertexAttribPointer(position, 3, gl.SHORT, false, stride, 0);
      gl.vertexAttribPointer(rgb, 3, gl.UNSIGNED_BYTE, true, stride, 6);
      gl.drawArrays(gl.TRIANGLES, 0, count);
    }
    // Scratch buffer sized from the same geometry used for animated wheels.
    const wheelFaces = wheel(0, 0, 0, 0);
    const wheelSize = CAD_WHEELS.length * wheelFaces.reduce((count, face) => count + 3 * (face.points.length - 2), 0);
    const wheelData = new DataView(new ArrayBuffer(wheelSize * stride));
    const draw = (w, h, basis, faces) => {
      if (gl.isContextLost()) return;
      if (surface.width !== w) surface.width = w;
      if (surface.height !== h) surface.height = h;
      gl.viewport(0, 0, w, h);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix3fv(projection, false, basis);
      triangles(bodyBuffer, body.length / stride);
      let offset = 0;
      for (const {points, fill} of faces) {
        const color = parseInt(fill.slice(1), 16);
        for (let i = 1; i < points.length - 1; i++) {
          for (const vertex of [points[0], points[i], points[i+1]]) {
            vertex.forEach((coordinate, axis) => wheelData.setInt16(offset + 2 * axis, Math.round(coordinate * 1000), true));
            wheelData.setUint8(offset + 6, color >> 16);
            wheelData.setUint8(offset + 7, color >> 8);
            wheelData.setUint8(offset + 8, color);
            offset += stride;
          }
        }
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, wheelBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, wheelData, gl.DYNAMIC_DRAW);
      triangles(wheelBuffer, offset / stride);
      return surface;
    };
    return {draw, surface};
  }

  function paintRearMesh(ctx, body, wheels, pixels, extent) {
    const image = ctx.createImageData(pixels, pixels);
    const depth = new Float32Array(pixels * pixels).fill(Infinity);
    const scale = pixels * extent / 2;
    const center = pixels / 2;
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
    const point = offset => [0, 2, 4].map(axis => view.getInt16(offset + axis, true) / 1000);
    const project = ([x,y,z]) => [center + scale * y, center + scale * z, x];
    function triangle(a, b, c, r, g, blue) {
      const [ax,ay,az] = project(a), [bx,by,bz] = project(b), [cx,cy,cz] = project(c);
      const area = (by-cy)*(ax-cx) + (cx-bx)*(ay-cy);
      if (!area) return;
      const left = Math.max(0, Math.floor(Math.min(ax,bx,cx)));
      const right = Math.min(pixels-1, Math.ceil(Math.max(ax,bx,cx)));
      const top = Math.max(0, Math.floor(Math.min(ay,by,cy)));
      const bottom = Math.min(pixels-1, Math.ceil(Math.max(ay,by,cy)));
      for (let y = top; y <= bottom; y++) {
        for (let x = left; x <= right; x++) {
          const dx = x + .5 - cx, dy = y + .5 - cy;
          const u = ((by-cy)*dx + (cx-bx)*dy) / area;
          const v = ((cy-ay)*dx + (ax-cx)*dy) / area;
          const w = 1 - u - v;
          if (u < 0 || v < 0 || w < 0) continue;
          const z = u*az + v*bz + w*cz, index = y*pixels + x;
          if (z >= depth[index]) continue;
          depth[index] = z;
          const offset = index * 4;
          image.data[offset] = r;
          image.data[offset+1] = g;
          image.data[offset+2] = blue;
          image.data[offset+3] = 255;
        }
      }
    }
    for (let offset = 0; offset < body.length; offset += cadStride * 3) {
      triangle(point(offset), point(offset+cadStride), point(offset+cadStride*2),
        body[offset+6], body[offset+7], body[offset+8]);
    }
    for (const {points, fill} of wheels) {
      const color = parseInt(fill.slice(1), 16);
      for (let i = 1; i < points.length-1; i++) {
        triangle(points[0],points[i],points[i+1],color >> 16,color >> 8 & 255,color & 255);
      }
    }
    ctx.putImageData(image, 0, 0);
  }

  function orientationView(canvas, reducedMotion, drawCad) {
    const doc = canvas.ownerDocument, ctx = canvas.getContext('2d'), view = doc.defaultView;
    function theme() {
      const styles = view.getComputedStyle(canvas);
      const token = name => styles.getPropertyValue('--' + name).trim();
      return {outline:token('car-outline'), axes:['long','lat','vert'].map(axis => token('vector-' + axis)),
        resultant:token('vector-net'), background:token('track-map'), compass:token('track-map-text'), mono:token('mono')};
    }
    let palette = theme();
    let pose, target, frame = 0, previousTime;
    const spins = [0, 0, 0, 0];
    function drawVectors(project, rotate, width, height) {
      const acceleration = pose.acceleration;
      const axes = acceleration.map((value, i) => ({
        length:finite(value) ? Math.abs(value) : 0, color:palette.axes[i],
        direction:[0, 1, 2].map(axis => axis === i ? value : 0),
      }));
      const active = axes.filter(axis => axis.length >= .055);
      const net = acceleration.every(finite) && active.length > 1;
      if (net) active.unshift({length:Math.hypot(...acceleration), color:palette.resultant, direction:acceleration, dashed:true});
      const [x,y] = project(rotate([0,0,-.36]));
      const longest = Math.max(2, ...active.map(axis => axis.length));
      const arrows = active.map(axis => {
        const [endX,endY] = project(rotate(axis.direction.map((value, i) => value * 1.95 / longest - (i === 2 ? .36 : 0))));
        return {...axis, offsetX:endX - x, offsetY:endY - y};
      });
      // Fit all vectors together so their relative lengths stay meaningful.
      const fit = (origin, offset, extent) => {
        if (offset > 0) return (extent - diagramPadding - origin) / offset;
        if (offset < 0) return (diagramPadding - origin) / offset;
        return 1;
      };
      const arrowScale = Math.max(0, Math.min(1, ...arrows.map(({offsetX, offsetY}) =>
        Math.min(fit(x, offsetX, width), fit(y, offsetY, height)))));
      for (const {color, dashed, offsetX, offsetY} of arrows) {
        const endX = x + offsetX * arrowScale, endY = y + offsetY * arrowScale;
        const length = Math.hypot(endX - x, endY - y);
        if (length < 4) continue;
        const dx = (endX - x) / length, dy = (endY - y) / length, head = Math.min(9, length * .56);
        ctx.beginPath(); ctx.moveTo(x,y); ctx.lineTo(endX,endY);
        ctx.setLineDash(dashed ? [4,3] : []);
        ctx.lineWidth = 5.5; ctx.strokeStyle = palette.background; ctx.stroke();
        ctx.lineWidth = 3.2; ctx.strokeStyle = color; ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath(); ctx.moveTo(endX,endY);
        ctx.lineTo(endX - head * dx + head * .55 * dy, endY - head * dy - head * .55 * dx);
        ctx.lineTo(endX - head * dx - head * .55 * dy, endY - head * dy + head * .55 * dx);
        ctx.closePath();
        ctx.lineWidth = 2; ctx.strokeStyle = palette.background; ctx.stroke();
        ctx.fillStyle = color; ctx.fill();
      }
    }
    function draw() {
      const {width,height} = canvas.getBoundingClientRect();
      if (!width || !height) return;
      const ratio = Math.min(view.devicePixelRatio || 1, 2);
      const w = Math.round(width*ratio), h = Math.round(height*ratio);
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      ctx.setTransform(ratio,0,0,ratio,0,0);
      ctx.clearRect(0,0,width,height);
      if (!pose) return;
      const rotate = rotateBody(pose.angles);
      const project = point => camera(rotate(point));
      if (drawCad.available()) {
        // Bound the projection for every heading, with extra room as pitch and roll grow.
        const tilt = Math.hypot(rotate([0,0,1])[0], rotate([0,0,1])[1]);
        const scale = Math.max(0, Math.min((width / 2 - diagramPadding) / 1.7,
          (height / 2 - diagramPadding) / Math.min(1.74, 1.38 + .8 * tilt)));
        const basis = [[1,0,0],[0,1,0],[0,0,1]].flatMap(axis => {
          const [x,y,z] = project(axis);
          return [2 * scale * x / width, -2 * scale * y / height, z / 2];
        });
        const wheels = CAD_WHEELS.flatMap(([x,y], i) => wheel(x,y,spins[i],x > 0 ? pose.steer : 0,.196,pose.rates[i]));
        const surface = drawCad.render(w, h, basis, wheels);
        if (surface) {
          canvas.dataset.model = '2027';
          ctx.drawImage(surface, 0, 0, width, height);
          finish(point => [width / 2 + scale * point[0], height / 2 + scale * point[1]], rotate, width, height);
          return;
        }
      }
      canvas.dataset.model = 'schematic';
      const wheels = WHEELS.flatMap(([,x,y], i) => wheel(x,y,spins[i],x > 0 ? pose.steer : 0,undefined,pose.rates[i]));
      let halfWidth = levelWidth, halfHeight = levelHeight;
      const faces = [...mesh, ...wheels].map(face => {
        const vertices = face.points.map(point => {
          const projected = project(point);
          halfWidth = Math.max(halfWidth, Math.abs(projected[0]));
          halfHeight = Math.max(halfHeight, Math.abs(projected[1]));
          return projected;
        });
        const depth = vertices.reduce((sum, point) => sum + point[2], 0) / vertices.length;
        return {vertices, fill: face.fill, depth};
      });
      const scale = Math.max(0, Math.min((width / 2 - diagramPadding) / halfWidth, (height / 2 - diagramPadding) / halfHeight));
      const toScreen = ([x,y]) => [width / 2 + scale * x, height / 2 + scale * y];
      const polygon = (vertices, color) => {
        ctx.beginPath();
        vertices.forEach(([x,y], i) => i ? ctx.lineTo(x,y) : ctx.moveTo(x,y));
        ctx.closePath(); ctx.fillStyle = color; ctx.fill(); ctx.stroke();
      };
      ctx.lineJoin = 'round';
      ctx.strokeStyle = palette.outline; ctx.lineWidth = .8;
      faces.sort((a,b) => b.depth-a.depth).forEach(face => polygon(face.vertices.map(toScreen), face.fill));
      finish(toScreen, rotate, width, height);
    }
    function finish(toScreen, rotate, width, height) {
      drawVectors(point => toScreen(camera(point)), rotate, width, height);
      ctx.font = '12px ' + palette.mono;
      ctx.fillStyle = ctx.strokeStyle = palette.compass;
      ctx.fillText('N', 16, 21);
      ctx.beginPath(); ctx.moveTo(19.5, 27); ctx.lineTo(19.5, 42);
      ctx.lineWidth = 1; ctx.stroke();
    }
    function stop() {
      if (frame) view.cancelAnimationFrame(frame);
      frame = 0;
      previousTime = undefined;
    }
    function animate(now) {
      frame = 0;
      if (!target || canvas.ownerDocument.hidden || reducedMotion.matches) {stop(); return;}
      const dt = previousTime === undefined ? 1 / 60 : Math.min(.05, (now - previousTime) / 1000);
      previousTime = now;
      let changing = false;
      const ease = (from, to, tolerance) => {
        if (!finite(from) || !finite(to) || Math.abs(from - to) < tolerance) return to;
        changing = true;
        return damp(from, to, dt, .08);
      };
      pose.angles = pose.angles.map((angle, i) => ease(angle, angle + angleDelta(angle, target.angles[i]), .04));
      pose.steer = ease(pose.steer, target.steer, .04);
      pose.acceleration = pose.acceleration.map((value, i) => ease(value, target.acceleration[i], .004));
      pose.rates = pose.rates.map((rate, i) => ease(rate, target.rates[i], .01));
      pose.rates.forEach((rate,i) => {spins[i] = (spins[i] + Math.PI * 2 * rate * dt) % (Math.PI * 2);});
      draw();
      if (changing || pose.rates.some(rate => rate !== 0)) frame = view.requestAnimationFrame(animate);
      else stop();
    }
    new view.ResizeObserver(draw).observe(canvas);
    view.addEventListener('srt-theme-change', () => {palette = theme(); draw();});
    reducedMotion.addEventListener('change', () => {
      stop();
      if (target) pose = {...target};
      draw();
      if (target && !reducedMotion.matches) frame = view.requestAnimationFrame(animate);
    });
    function update(next) {
      const previous = target;
      target = next;
      const jump = previous && next && (next.time < previous.time || next.time - previous.time > 1.25);
      if (!next || !pose || jump || reducedMotion.matches || canvas.ownerDocument.hidden) {
        stop();
        if (jump || !next || reducedMotion.matches) spins.fill(0);
        pose = next ? {...next} : null;
        draw();
      }
      if (next && !frame && !reducedMotion.matches && !canvas.ownerDocument.hidden) frame = view.requestAnimationFrame(animate);
    }
    return {update, draw};
  }

  function nearestGGSample(samples, x, y) {
    const hits = samples.map(sample => ({sample, distance:Math.hypot(sample.x - x, sample.y - y)}));
    const closest = hits.reduce((minimum, hit) => Math.min(minimum, hit.distance), Infinity);
    let selected;
    for (const {sample, distance} of hits) {
      // Give overlapping dots to the latest recorded sample.
      if (distance <= closest + 1.6 && (!selected || sample.time >= selected.time)) selected = sample;
    }
    return selected;
  }

  function smoothGGSample(previous, lat, long, time) {
    const elapsed = previous ? time - previous.time : 0;
    const blended = elapsed > 0 && elapsed <= 1.25;
    return {lat, long, time,
      plotLat:blended ? damp(previous.plotLat, lat, elapsed, .075) : lat,
      plotLong:blended ? damp(previous.plotLong, long, elapsed, .075) : long};
  }

  function dynamicsView(doc, drawCad, warn) {
    const $ = id => doc.getElementById(id);
    const view = doc.defaultView;
    const gg = $('trackGG'), rear = $('trackRearRoll'), tooltip = $('trackGGTooltip');
    const ggCtx = gg.getContext('2d'), rearCtx = rear.getContext('2d');
    const rearModel = doc.createElement('canvas');
    const rearModelCtx = rearModel.getContext('2d');
    let rearModelPixels = 0;
    let points = [], lastTime, lastSource, roll, plotFrame, pointer;
    let colors;
    function setColors() {
      const style = view.getComputedStyle(gg);
      colors = Object.fromEntries(['muted','line','plot-reference','positive','danger','surface','ink','roll-level','roll-body']
        .map(name => [name, style.getPropertyValue('--' + name).trim()]));
    }
    function size(canvas, ctx) {
      const {width, height} = canvas.getBoundingClientRect();
      const ratio = Math.min(view.devicePixelRatio || 1, 2);
      const w = Math.round(width * ratio), h = Math.round(height * ratio);
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      return [width, height];
    }
    function line(ctx, x, y, endX, endY) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(endX, endY);
      ctx.stroke();
    }
    function circle(ctx, x, y, radius, fill) {
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      if (fill) ctx.fill();
      else ctx.stroke();
    }
    function drawGG() {
      const [width,height] = size(gg,ggCtx);
      const radius = Math.min(width / 2 - 36, height / 2 - 16);
      if (radius <= 0) {tooltip.hidden = true; return;}
      const x = width / 2, y = height / 2;
      const range = Math.max(2, Math.ceil(Math.max(0, ...points.map(p => Math.hypot(p.lat,p.long)))));
      const scale = radius / range;
      ggCtx.strokeStyle = colors.line;
      for (let ring = 1; ring <= Math.min(range, 4); ring++) {
        circle(ggCtx, x, y, radius * ring / Math.min(range, 4));
      }
      line(ggCtx,x-radius,y,x+radius,y);
      line(ggCtx,x,y-radius,x,y+radius);
      ggCtx.fillStyle = colors.muted;
      ggCtx.font = '11px system-ui';
      ggCtx.textAlign = 'center';
      ggCtx.fillText('Accel', x, y-radius-5);
      ggCtx.fillText('Brake', x, y+radius+13);
      ggCtx.textAlign = 'right';
      ggCtx.fillText('Left', x-radius-5, y+4);
      ggCtx.fillText(range + ' g', x+radius, y-radius+11);
      ggCtx.textAlign = 'left';
      ggCtx.fillText('Right', x+radius+5, y+4);
      const samples = points.map(point => ({...point,x:x+scale*point.plotLat,y:y-scale*point.plotLong}));
      ggCtx.fillStyle = colors['plot-reference'];
      const last = samples.at(-1);
      for (const point of samples) {
        const recency = Math.max(0, 1 - ((finite(lastTime) ? lastTime : last.time) - point.time) / 30) ** 2;
        ggCtx.globalAlpha = .18 + .66 * recency;
        circle(ggCtx,point.x,point.y,1.25 + 1.1 * recency,true);
      }
      ggCtx.globalAlpha = 1;
      if (last && last.time === lastTime) {
        ggCtx.fillStyle = colors.positive;
        circle(ggCtx,last.x,last.y,3.6,true);
      }
      const rect = gg.getBoundingClientRect();
      const selected = pointer && nearestGGSample(samples, pointer.clientX - rect.left, pointer.clientY - rect.top);
      tooltip.hidden = !selected;
      if (!selected) return;
      ggCtx.strokeStyle = colors.ink;
      circle(ggCtx,selected.x,selected.y,5.5);
      text(tooltip, `${display(selected.time,3,' s')} · Lateral ${display(selected.lat,2,' g')} · Longitudinal ${display(selected.long,2,' g')}`);
      const {offsetWidth, offsetHeight} = tooltip;
      tooltip.style.left = Math.max(8, Math.min(selected.x + 10, width - offsetWidth - 8)) + 'px';
      tooltip.style.top = (selected.y >= offsetHeight + 14 ? selected.y - offsetHeight - 6 : selected.y + 10) + 'px';
    }
    function rearImage(pixels) {
      if (rearModelPixels === pixels) return rearModel;
      if (!drawCad.body) return;
      // The rear projection looks along +X, with +Y right and +Z down.
      const extent = 1 / 1.05;
      const basis = [0, 0, .5, extent, 0, 0, 0, -extent, 0];
      const wheels = CAD_WHEELS.flatMap(([x,y]) => wheel(x,y,0,0,.196));
      const image = drawCad.render(pixels, pixels, basis, wheels);
      rearModel.width = rearModel.height = rearModelPixels = pixels;
      if (image) rearModelCtx.drawImage(image, 0, 0);
      else paintRearMesh(rearModelCtx, drawCad.body, wheels, pixels, extent);
      return rearModel;
    }
    function drawRoll() {
      const [width,height] = size(rear,rearCtx);
      const scale = Math.min((width / 2 - 12) / 1.05, (height / 2 - 8) / 1.05);
      if (scale <= 0) return;
      const angle = radians(roll), cos = Math.cos(angle), sin = Math.sin(angle);
      const edge = 2.1 * scale;
      const image = finite(roll) && rearImage(Math.max(1, Math.round(edge * rear.width / width)));
      rear.dataset.model = !finite(roll) ? '' : image ? '2027' : 'schematic';
      rearCtx.save();
      rearCtx.translate(width / 2,height / 2);
      if (image) {
        rearCtx.save();
        rearCtx.rotate(angle);
        rearCtx.drawImage(image, -edge / 2, -edge / 2, edge, edge);
        rearCtx.restore();
      }
      if (finite(roll) && !image) {
        rearCtx.save();
        rearCtx.scale(scale / 70,scale / 70);
        rearCtx.rotate(angle);
        rearCtx.fillStyle = colors.surface;
        rearCtx.strokeStyle = colors.muted;
        for (const x of [-74,53]) {
          rearCtx.beginPath();
          rearCtx.roundRect(x,-17,21,43,5);
          rearCtx.fill();
          rearCtx.stroke();
        }
        rearCtx.strokeStyle = colors['plot-reference'];
        rearCtx.lineWidth = 1.6;
        line(rearCtx,-53,0,53,0);
        line(rearCtx,-19,-34,-19,-12);
        line(rearCtx,19,-34,19,-12);
        rearCtx.beginPath();
        rearCtx.moveTo(-45,15); rearCtx.lineTo(-28,-13);
        rearCtx.lineTo(28,-13); rearCtx.lineTo(45,15);
        rearCtx.closePath();
        rearCtx.fill();
        rearCtx.stroke();
        rearCtx.fillStyle = colors.danger;
        rearCtx.fillRect(-59,-43,118,9);
        rearCtx.restore();
      }
      const bodyEnd = .92 * scale;
      const levelEnd = Math.min(width / 2 - 10, Math.max(106, bodyEnd + 22));
      rearCtx.lineWidth = 1.8;
      rearCtx.strokeStyle = colors['roll-level'];
      rearCtx.setLineDash([6,4]);
      line(rearCtx,-levelEnd,0,levelEnd,0);
      rearCtx.setLineDash([]);
      rearCtx.fillStyle = colors['roll-level'];
      rearCtx.font = '11px system-ui';
      rearCtx.fillText('Level',-levelEnd,-7);
      if (finite(roll)) {
        const x = bodyEnd * cos, y = bodyEnd * sin;
        rearCtx.strokeStyle = colors.surface;
        rearCtx.lineWidth = 4.5;
        line(rearCtx,-x,-y,x,y);
        rearCtx.strokeStyle = colors['roll-body'];
        rearCtx.lineWidth = 2.5;
        line(rearCtx,-x,-y,x,y);
      }
      rearCtx.restore();
    }
    const draw = () => {drawGG(); drawRoll();};
    setColors();
    const observer = new view.ResizeObserver(draw);
    observer.observe(gg);
    observer.observe(rear);
    gg.addEventListener('pointermove', event => {pointer = event; drawGG();});
    gg.addEventListener('pointerleave', () => {pointer = undefined; drawGG();});
    view.addEventListener('srt-theme-change', () => {setColors(); draw();});
    const values = [
      ['trackFyTotal','SRT Total Lat Force Est',0,' N'], ['trackFyFront','SRT Front Lat Force Est',0,' N'],
      ['trackFyRear','SRT Rear Lat Force Est',0,' N'], ['trackSideslip','SRT Sideslip',1,'°'],
      ['trackSlipFront','SRT Front Axle Slip',1,'°'], ['trackSlipRear','SRT Rear Axle Slip',1,'°'],
      ['trackSuspensionFront','SRT F Suspension Roll',1,'°'], ['trackSuspensionRear','SRT R Suspension Roll',1,'°'],
      ['trackRollLeft','SRT Roll Fit Left',2,' °/g'], ['trackRollRight','SRT Roll Fit Right',2,' °/g'],
    ];
    return {
      drawRoll,
      reset() {
        points = [];
        pointer = undefined;
        lastTime = lastSource = plotFrame = undefined;
        roll = undefined;
        draw();
      },
      update(d, fields, state, sensorRoll) {
        const active = state === 'Live';
        const dynamics = active ? d.dynamics || {} : {};
        const data = dynamics.values || {};
        const ref = finite(data['SRT Road Relative Body Roll']) ? 'Road-relative' :
          finite(data['SRT Body Roll']) ? 'Body attitude' : 'Sensor attitude';
        roll = data['SRT Road Relative Body Roll'] ?? data['SRT Body Roll'] ?? sensorRoll;
        const long = data['SRT CG Lin Long Accel'] ?? data['SRT Body Lin Long Accel'];
        const lat = data['SRT CG Lin Lat Accel'] ?? data['SRT Body Lin Lat Accel'];
        const rawNames = ['Attitude_LinBodyAcc_Y_mps2','Attitude_LinBodyAcc_X_mps2'];
        const raw = rawNames.map(name => fields[name]);
        const frame = finite(long) && finite(lat) ? (finite(data['SRT CG Lin Long Accel']) ? 'CG' : 'Vehicle') :
          raw.every(finite) ? 'Sensor' : undefined;
        const source = d.replaying ? d.replay?.id : d.session ?? 'stream';
        const time = fields.Pi_Elapsed_Time_s ?? fields.Sample_Time_s ?? fields.Binary_TimeStartup_ns / 1e9;
        if (!active || source !== lastSource || time < lastTime || time - lastTime > 1.25) {
          points = [];
          plotFrame = undefined;
        }
        const frames = ['Sensor','Vehicle','CG'];
        if (frame && frames.indexOf(frame) > frames.indexOf(plotFrame)) {
          points = [];
          plotFrame = frame;
        }
        const point = frame && frame === plotFrame ? (frame === 'Sensor' ? raw.map(value => value / 9.80665) : [lat,long]) : [];
        if (finite(time) && (time !== lastTime || source !== lastSource)) {
          points = points.filter(sample => time - sample.time <= 30);
          if (point.length && Math.hypot(...point) <= 20) points.push(smoothGGSample(points.at(-1), ...point, time));
        }
        lastTime = time;
        lastSource = source;
        const quality = data['SRT INS Quality Valid'];
        const sides = ['Left', 'Right'];
        const sensorFits = d.replaying && !dynamics.roll_fit_labels && !sides.some(side => Object.hasOwn(data, 'SRT Roll Fit ' + side)) &&
          sides.some(side => Object.hasOwn(data, 'SRT Sensor Roll Fit ' + side));
        const fitChannel = key => sensorFits && key.startsWith('SRT Roll Fit ') ? key.replace('SRT Roll', 'SRT Sensor Roll') : key;
        const fitAvailable = sides.some(side => finite(data[fitChannel('SRT Roll Fit ' + side)]));
        text($('trackDynamicsState'), !active ? state : (dynamics.profile_status ? 'Invalid vehicle profile' : '') ||
          (quality === 0 ? 'INS quality below threshold' : d.replaying ? 'Replay data' :
            dynamics.calibrated ? 'Live estimates' : 'Vehicle calibration needed for force and slip'));
        text($('trackGGSource'), plotFrame ? plotFrame + ' linear · Last 30 s' : 'Waiting for linear acceleration');
        text($('trackRollReference'), finite(roll) ? 'Rear view · ' + ref : 'Rear view');
        text($('trackRearRollValue'), display(roll,1,'°'));
        const rollPresent = attitudeFields[2].some(name => Object.hasOwn(fields, name));
        warn('trackRearRollValue', finite(roll) ? null : vnWarning('roll angle', state, d.replaying, rollPresent));
        const accelerationPresent = rawNames.every(name => Object.hasOwn(fields, name)) ||
          ['Lat', 'Long'].every(axis => ['CG', 'Body'].some(frame => Object.hasOwn(data, 'SRT ' + frame + ' Lin ' + axis + ' Accel')));
        warn('trackGG', points.length ? null : vnWarning('linear acceleration samples', state, d.replaying, accelerationPresent));
        const fitLabels = [...new Set(Object.values(dynamics.roll_fit_labels || {}))];
        const replayFit = fitLabels.length > 1 ? 'See each gradient for its reference' :
          fitLabels[0] || (sensorFits ? 'Sensor-frame fit · Road bank unknown' : 'Recorded fit');
        text($('trackRollFitStatus'), d.replaying ? (fitAvailable ? replayFit : 'Roll fit unavailable') :
          !fitAvailable ? 'Gradients need steady corners at different lateral g.' :
            dynamics.roll_reference === 'Road-relative' ? 'Steady corners · Last 60 s' :
              dynamics.roll_reference + ' estimate · Road bank unknown');
        for (const [id,channel,places,unit] of values) {
          const key = fitChannel(channel);
          const reading = $(id);
          text(reading,display(data[key],places,unit));
          reading.title = dynamics.roll_fit_labels?.[channel] || '';
          let diagnosis;
          if (!finite(data[key])) {
            if (!active) diagnosis = deviceWarning('VN-300', state);
            else diagnosis = dynamics.warnings?.[channel] || (dynamics.profile_status ? issue('Invalid vehicle profile', 'caution') :
              d.replaying ? issue('Replay calculation unavailable', 'caution') :
              issue('Missing VN-300 binary data'));
          }
          warn(id, diagnosis);
        }
        draw();
      },
    };
  }

  function loadBrakeScale(view) {
    try {
      const saved = JSON.parse(view.localStorage.getItem(SCALE_KEY));
      if (saved && validScale(saved)) return saved;
    } catch {}
    return DEFAULT_SCALE;
  }

  function mountBrakeScale(doc) {
    const min = doc.getElementById('brakeScaleMin'), max = doc.getElementById('brakeScaleMax');
    const message = doc.getElementById('brakeScaleStatus'), view = doc.defaultView;
    const scale = loadBrakeScale(view);
    min.value = scale.min;
    max.value = scale.max;
    const showRange = range => text(doc.getElementById('brakeScaleRange'), range.min + '–' + range.max + ' psi');
    showRange(scale);
    doc.getElementById('brakeScaleForm').onsubmit = event => {
      event.preventDefault();
      const next = {min:min.valueAsNumber, max:max.valueAsNumber};
      if (!validScale(next)) {
        text(message, 'Enter a nonnegative minimum and a higher maximum.');
        message.dataset.tone = 'danger';
        return;
      }
      try {
        view.localStorage.setItem(SCALE_KEY, JSON.stringify(next));
        showRange(next);
        text(message, 'Saved on this browser.');
        message.dataset.tone = 'positive';
      } catch {
        text(message, 'Browser storage is unavailable.');
        message.dataset.tone = 'danger';
      }
    };
  }

  function create(doc, freshnessLimit) {
    const $ = id => doc.getElementById(id);
    const view = doc.defaultView;
    let scale = loadBrakeScale(view), packet;
    const reducedMotion = view.matchMedia('(prefers-reduced-motion: reduce)');
    const warn = warningView(doc);
    let cad;
    const drawCad = {available: () => Boolean(cad), render: (...args) => cad?.draw(...args)};
    const model = orientationView($('trackCar'), reducedMotion, drawCad);
    const dynamics = dynamicsView(doc, drawCad, warn);
    const redrawModels = () => {model.draw(); dynamics.drawRoll();};
    view.fetch('/assets/srt-2027-car.bin')
      .then(response => response.ok ? response.arrayBuffer() : null)
      .then(data => {
        if (!data || data.byteLength < 34 || new DataView(data).getUint32(0) !== 0x53525431) return;
        const body = new Uint8Array(data, 4);
        if (body.length % (3 * cadStride)) return;
        drawCad.body = body;
        cad = cadRenderer(doc, body);
        cad?.surface.addEventListener('webglcontextlost', () => {cad = undefined; redrawModels();}, {once:true});
        redrawModels();
      })
      .catch(() => {}); // The schematics remain available without the mesh or WebGL.
    const readings = new Map();
    let lastSampleTime;
    function showAttitudeValue(id, value, precision, unit, jitter, deadband) {
      const stabilized = steadyReading(value, readings.get(id), jitter, deadband);
      const el = $(id);
      const rounded = finite(stabilized) ? Number(stabilized.toFixed(precision)) : undefined;
      const sign = !finite(rounded) ? '' : rounded < 0 ? 'negative' : 'nonnegative';
      if (el.dataset.sign !== sign) el.dataset.sign = sign;
      text(el, display(stabilized, precision, unit));
      readings.set(id, stabilized);
      return stabilized;
    }
    const bars = new Map(['trackThrottle','trackBrakeFront','trackBrakeRear'].map(id => {
      const meter = $(id + 'Meter');
      return [id,{meter,element:meter.firstElementChild,value:0,target:0,timeConstant:id === 'trackThrottle' ? .05 : .04}];
    }));
    let barFrame = 0, previousBarTime;
    function setBarFill(bar, value) {
      if (value === bar.value) return;
      bar.value = value;
      bar.element.style.transform = 'scaleY(' + value + ')';
    }
    function animateBars(now) {
      const dt = previousBarTime === undefined ? 1 / 60 : Math.min(.05, (now - previousBarTime) / 1000);
      previousBarTime = now;
      let moving = false;
      for (const bar of bars.values()) {
        const {target, timeConstant} = bar;
        const value = Math.abs(bar.value - target) < .001 || reducedMotion.matches ? target : damp(bar.value, target, dt, timeConstant);
        setBarFill(bar, value);
        moving ||= value !== target;
      }
      barFrame = moving ? view.requestAnimationFrame(animateBars) : 0;
      if (!moving) previousBarTime = undefined;
    }
    function inputReading(id, value, precision) {
      const reading = $(id + 'Value');
      text(reading, display(value, precision, ''));
      reading.parentElement.dataset.available = String(finite(value));
    }
    function showBar(id, signal, min, max) {
      inputReading(id, signal.value, 0);
      const bar = bars.get(id);
      bar.target = fill(signal.value, min, max);
      const live = signal.state === 'Live';
      if (!live || reducedMotion.matches) setBarFill(bar, bar.target);
      else if (!barFrame && bar.value !== bar.target) barFrame = view.requestAnimationFrame(animateBars);
      bar.meter.dataset.available = String(live);
    }
    const inputStatus = state => ({Live:'', Unavailable:'No data', Disconnected:'Offline'}[state] ?? state);
    function drawInputs() {
      const [d, canState, steeringState] = packet || [{}, 'Waiting', 'Waiting'];
      const signals = d.track_can || {};
      $('trackBrakeHeading').title = 'Bar range ' + scale.min + '–' + scale.max + ' psi';
      const pedals = [
        ['trackThrottle','throttle','Throttle position',0,100],
        ['trackBrakeFront','brakeFront','Front brake pressure',scale.min,scale.max],
        ['trackBrakeRear','brakeRear','Rear brake pressure',scale.min,scale.max],
      ].map(([id,key,label,min,max]) => ({id,key,label,min,max,signal:decodedSignal(signals[key], canState, freshnessLimit)}));
      const pedalState = pedals[0].signal.state;
      const shared = pedalState !== 'Live' && pedals.every(pedal => pedal.signal.state === pedalState);
      for (const {id,key,label,min,max,signal} of pedals) {
        showBar(id, signal, min, max);
        text($(id + 'State'), shared ? '' : inputStatus(signal.state));
        warn(id, canWarning(d, key, label, signal.state));
      }
      const steering = steeringState === 'Live' ? d.steering?.angle_deg : null;
      const steeringStatus = finite(steering) ? '' : steeringState === 'Live' ? 'Uncalibrated' : inputStatus(steeringState);
      const sharedStatus = shared ? inputStatus(pedalState) : '';
      const allInputs = !!sharedStatus && sharedStatus === steeringStatus;
      text($('driverInputsStatus'), allInputs && sharedStatus === 'Waiting' ? 'Waiting for driver inputs' :
        sharedStatus && !allInputs ? 'Pedals · ' + sharedStatus : sharedStatus);
      const angle = finite(steering) ? Number(steering.toFixed(1)) : NaN;
      inputReading('trackSteering', Math.abs(angle), 1);
      text($('trackSteeringState'), finite(angle) ? (angle === 0 ? 'Center' : angle < 0 ? 'Left' : 'Right') :
        allInputs ? '' : steeringStatus);
      $('trackWheelGraphic').dataset.available = String(finite(angle));
      $('trackWheel').style.transform = finite(angle) ? 'rotate(' + angle + 'deg)' : '';
      const steeringIssue = d.steering?.outside_calibration ? issue('Steering outside calibration', 'caution') :
        d.steering?.calibration ? issue('Invalid steering angle', 'caution') : issue('Missing steering calibration');
      warn('trackSteering', finite(steering) ? null : d.replaying ? issue('Missing steering sample in .ld') :
        steeringState === 'Live' ? steeringIssue : deviceWarning('Steering sensor', steeringState));
    }
    view.addEventListener('storage', event => {
      if (event.key !== SCALE_KEY && event.key !== null) return;
      scale = loadBrakeScale(view);
      drawInputs();
    });
    drawInputs();
    return {
      resetDynamics: dynamics.reset,
      warn,
      update(d, vnState, canState, steeringState) {
        packet = [d, canState, steeringState];
        drawInputs();
        const fields = vnState === 'Live' ? d.fields || {} : {};
        const {angles, yawRate, acceleration, accelerationLabel} = motion(fields);
        dynamics.update(d, fields, vnState, angles[2]);
        const course = gpsCourse(fields);
        const diagramAngles = [course ?? angles[0], angles[1], angles[2]];
        const attitudeAvailable = diagramAngles.every(finite);
        const time = fields.Pi_Elapsed_Time_s ?? fields.Sample_Time_s;
        if (!finite(time) || time < lastSampleTime || time - lastSampleTime > 1.25) readings.clear();
        lastSampleTime = time;
        const speed = fields.Speed_mph ?? fields.Speed_mps / .44704;
        const stationary = finite(speed) && Math.abs(speed) < .75;
        const wheels = wheelMotion(fields, steeringState === 'Live' ? d.steering?.angle_deg : undefined,
          yawRate, d.track_can, canState, freshnessLimit, d.dynamics?.radii_m);
        const finished = d.replaying && d.replay_position_s >= d.replay.duration_s;
        model.update(attitudeAvailable ? {angles:diagramAngles, acceleration, ...wheels,
          rates:finished ? [0,0,0,0] : wheels.rates, time} : null);
        $('trackCarEmpty').hidden = attitudeAvailable;
        const hasAngles = attitudeFields.every((names, i) => (i === 0 && finite(course)) || names.some(name => Object.hasOwn(fields, name)));
        warn('trackAttitude', attitudeAvailable ? null : vnWarning('attitude samples', vnState, d.replaying, hasAngles));
        text($('trackAttitudeState'), attitudeAvailable ? finite(course) ? 'GPS course' : 'VN300' :
          vnState === 'Live' ? 'Attitude unavailable' : vnState);
        text($('trackCarEmpty'), vnState === 'Inactive' ? 'Start stream to view attitude' : vnState === 'Live' ? 'Waiting for yaw, pitch and roll' : 'No live attitude');
        ['trackYaw','trackPitch','trackRoll'].forEach((id, i) =>
          showAttitudeValue(id, angles[i], 1, '°', stationary ? .085 : .04, stationary ? .08 : .045));
        showAttitudeValue('trackYawRate', yawRate, 2, ' rad/s', stationary ? .01 : .004, stationary ? .015 : .007);
        text($('trackAccelLabel'), accelerationLabel);
        const displayedAcceleration = ['trackAccelLong','trackAccelLat','trackAccelVert'].map((id, i) =>
          showAttitudeValue(id, acceleration[i], 2, ' g', stationary ? .012 : .005, stationary ? .02 : .012));
        const resultant = displayedAcceleration.every(finite) ? Math.hypot(...displayedAcceleration) : undefined;
        text($('trackAccelNet'), display(resultant, 2, ' g'));
      },
    };
  }
  return {create, mountBrakeScale, validScale, fill, decodedSignal, canWarning, vnWarning, motion, gpsCourse, rotateBody, wheelMotion, damp, angleDelta, steadyReading, nearestGGSample, smoothGGSample};
});

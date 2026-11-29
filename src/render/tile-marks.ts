// Deploy-grid tiles under squads while planning (DESIGN §2): one instanced quad per squad, the exact rectangle of
// tiles it takes (match.ts squadTiles), drawn as a crisp outline with a light fill. Own squads in the team colour,
// the selection brighter, the squad being placed green where it may land and red where it may not. One draw call,
// no dither; drawn only when the planning view changes (render on demand).
import * as THREE from 'three';

export type TileTone = 'own' | 'sel' | 'ok' | 'bad';

export interface TileMark {
  /** World centre of the rectangle (y = ground). */
  x: number;
  y: number;
  z: number;
  /** Metres across (world X) and deep (world Z). */
  w: number;
  d: number;
  tone: TileTone;
}

const TONES: Record<TileTone, { color: THREE.Color; fill: number; line: number }> = {
  own: { color: new THREE.Color(0xffffff), fill: 0.05, line: 0.45 },
  sel: { color: new THREE.Color(0xffe9a8), fill: 0.12, line: 0.95 },
  ok: { color: new THREE.Color(0x6dff8a), fill: 0.2, line: 1.0 },
  bad: { color: new THREE.Color(0xff4d4d), fill: 0.24, line: 1.0 },
};

const VERT = /* glsl */ `
attribute vec3 iColor;
attribute vec2 iSize;
attribute vec2 iTone;
varying vec2 vP;
varying vec2 vHalf;
varying vec3 vCol;
varying vec2 vTone;
#include <fog_pars_vertex>
void main() {
  vHalf = iSize * 0.5;
  vP = position.xz * iSize;
  vCol = iColor;
  vTone = iTone;
  vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position.x * iSize.x, 0.0, position.z * iSize.y, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const FRAG = /* glsl */ `
varying vec2 vP;
varying vec2 vHalf;
varying vec3 vCol;
varying vec2 vTone;
#include <fog_pars_fragment>
void main() {
  // distance inside the rectangle's edge (m); the outline sits just inside it, so two touching squads show two lines
  vec2 q = vHalf - abs(vP);
  float inner = min(q.x, q.y);
  float fw = fwidth(inner);
  float line = 1.0 - smoothstep(0.1, 0.1 + max(fw, 0.02) * 1.5, abs(inner - 0.16));
  // small corner ticks read the rectangle even when the line is thin on screen
  float corner = step(max(q.x, q.y), 0.6) * (1.0 - smoothstep(0.0, 0.05 + fw, inner - 0.32));
  float a = clamp(line * vTone.y + corner * vTone.y * 0.5 + vTone.x, 0.0, 1.0);
  if (a < 0.01) discard;
  gl_FragColor = vec4(vCol * (1.0 + line * 0.5), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

export class TileMarks {
  readonly mesh: THREE.InstancedMesh;
  private readonly max = 48;
  private color: THREE.InstancedBufferAttribute;
  private size: THREE.InstancedBufferAttribute;
  private tone: THREE.InstancedBufferAttribute;
  private key = '';

  constructor() {
    const g = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.color = new THREE.InstancedBufferAttribute(new Float32Array(this.max * 3), 3);
    this.size = new THREE.InstancedBufferAttribute(new Float32Array(this.max * 2), 2);
    this.tone = new THREE.InstancedBufferAttribute(new Float32Array(this.max * 2), 2);
    g.setAttribute('iColor', this.color);
    g.setAttribute('iSize', this.size);
    g.setAttribute('iTone', this.tone);
    const m = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog]),
      transparent: true,
      depthWrite: false,
      fog: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -8,
    });
    this.mesh = new THREE.InstancedMesh(g, m, this.max);
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.name = 'tile-marks';
  }

  /** Replace the marks; `own` tints the 'own' tone (the team colour). False when nothing changed. */
  set(marks: TileMark[], own: THREE.Color): boolean {
    const key = own.getHexString() + marks.map((k) => `${k.x.toFixed(2)},${k.z.toFixed(2)},${k.w},${k.d},${k.tone}`).join(';');
    if (key === this.key) return false;
    this.key = key;
    const n = Math.min(this.max, marks.length);
    const m = new THREE.Matrix4();
    for (let i = 0; i < n; i++) {
      const k = marks[i];
      m.makeTranslation(k.x, k.y + 0.1, k.z);
      this.mesh.setMatrixAt(i, m);
      const t = TONES[k.tone];
      const c = k.tone === 'own' ? own : t.color;
      this.color.setXYZ(i, c.r, c.g, c.b);
      this.size.setXY(i, k.w, k.d);
      this.tone.setXY(i, t.fill, t.line);
    }
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.color.needsUpdate = true;
    this.size.needsUpdate = true;
    this.tone.needsUpdate = true;
    return true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

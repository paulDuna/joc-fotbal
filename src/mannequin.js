// Manechin 3D cu miscari filmate de la un om adevarat (modelul Xbot din exemplele three.js).
// Are animatiile: idle (sta), walk (merge), run (alearga). Le amestecam dupa viteza jucatorului.
import * as THREE from 'three';
import { GLTFLoader } from '../lib/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from '../lib/addons/utils/SkeletonUtils.js';

let gltf = null, baseScale = 1;

export function loadMannequin() {
  return new Promise((resolve) => {
    new GLTFLoader().load('./lib/models/Xbot.glb', (g) => {
      gltf = g;
      const box = new THREE.Box3().setFromObject(g.scene), h = box.max.y - box.min.y;
      baseScale = h > 0 ? 1.82 / h : 1;                 // inaltimea unui fotbalist: ~1.82 m
      const info = { h, meshes: [], bones: [] };
      g.scene.traverse((o) => {
        if (o.isSkinnedMesh) { o.geometry.computeBoundingBox(); const bb = o.geometry.boundingBox; info.meshes.push({ name: o.name, mat: o.material.name, min: bb.min.toArray().map((v) => +v.toFixed(3)), max: bb.max.toArray().map((v) => +v.toFixed(3)), scale: o.getWorldScale(new THREE.Vector3()).toArray().map((v) => +v.toFixed(4)) }); }
        if (o.isBone && /Head|Neck|Hips|Spine2$/.test(o.name)) info.bones.push(o.name + ':' + o.getWorldPosition(new THREE.Vector3()).toArray().map((v) => v.toFixed(3)).join(','));
      });
      window.__manInfo = info;
      resolve(g);
    }, undefined, () => resolve(null));
  });
}

// "Echipament" pictat pe manechin dupa pozitia fiecarui punct in poza de baza (in T, inaltime 1.8 m):
// cap si gat = piele, trunchi = tricou, brate = maneca scurta apoi piele, sold = sort, coapse = piele,
// gambe = jambiere, talpi = ghete. Asa arata ca un fotbalist imbracat, nu ca un robot.
const NUMTEX = new Map();                                 // numarul de pe spate (alb sau inchis, dupa tricou)
function numTex(num, dark) {
  const k = num + (dark ? 'd' : 'w'); if (NUMTEX.has(k)) return NUMTEX.get(k);
  const cv = document.createElement('canvas'); cv.width = cv.height = 128; const g = cv.getContext('2d');
  g.font = '900 96px Arial Black, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 8; g.strokeStyle = dark ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.45)'; g.strokeText(String(num), 64, 68);
  g.fillStyle = dark ? '#121a33' : '#ffffff'; g.fillText(String(num), 64, 68);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; NUMTEX.set(k, t); return t;
}
function kitMaterial(c) {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0.0 });
  const sc = new THREE.Color(c.shirt), lum = sc.r * 0.3 + sc.g * 0.59 + sc.b * 0.11;
  let trim = new THREE.Color(c.shorts); if (Math.abs(trim.r - sc.r) + Math.abs(trim.g - sc.g) + Math.abs(trim.b - sc.b) < 0.3) trim = new THREE.Color(lum > 0.6 ? 0x1b2440 : 0xffffff);
  const U = { uShirt: { value: sc }, uShorts: { value: new THREE.Color(c.shorts) }, uSocks: { value: new THREE.Color(c.socks) },
    uSkin: { value: new THREE.Color(c.skin) }, uBoot: { value: new THREE.Color(c.boot) }, uTrim: { value: trim }, uNum: { value: numTex(c.num ?? 10, lum > 0.6) } };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vBind;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vBind = position;
        {   // corp de fotbalist: piept si umeri lati, brate si picioare musculoase, gat gros, solduri inguste
          vec3 p = transformed; float ax = abs(p.x), sx = sign(p.x);
          float wa = p.y > 1.2 ? smoothstep(0.17, 0.28, ax) : 0.0;          // cat de mult e "brat" (trecere lina la umar)
          if (p.y > 0.97 && p.y <= 1.53) {                                 // trunchi in forma de V: talie ingusta, abdomen plat, piept si umeri foarte lati
            float k = smoothstep(1.02, 1.36, p.y);
            p.x = mix(p.x * mix(0.9, 1.3, k), p.x, wa); p.z = mix(p.z * mix(0.84, 1.16, k), p.z, wa);
          }
          if (wa > 0.0) {                                                  // brate (in poza de baza sunt orizontale)
            float sh = 1.0 + 0.15 * (1.0 - smoothstep(0.26, 0.42, ax)), f = mix(1.0, 1.3 * sh, wa);
            p.y = 1.42 + (p.y - 1.42) * f; p.z *= f; p.x += sx * 0.05 * wa;
          } else if (p.y > 0.8 && p.y <= 0.97) {                           // solduri inguste (barbatesti)
            p.x *= 0.85; p.z *= 0.9;
          } else if (p.y > 0.06 && p.y <= 0.8) {                           // coapse si gambe musculoase
            float lx = sx * 0.09, m = mix(1.12, 1.24, smoothstep(0.3, 0.7, p.y));
            p.x = lx + (p.x - lx) * m; p.z *= m;
          }
          if (p.y > 1.46 && ax < 0.09) { p.x *= 1.4; p.z *= 1.3; }        // gat gros
          if (p.z > 0.0 && ax < 0.21 && wa < 0.5) {                        // piept si abdomen plate in fata (fara "sani")
            if (p.y > 1.1 && p.y < 1.47) p.z *= 0.7;
            else if (p.y > 0.95 && p.y <= 1.1) p.z *= 0.8;
          }
          transformed = p;
        }`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vBind;\nuniform vec3 uShirt, uShorts, uSocks, uSkin, uBoot, uTrim; uniform sampler2D uNum;')
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', `
        float y = vBind.y, ax = abs(vBind.x);
        vec3 col = uSkin;
        if (ax > 0.2 && y > 1.2) { col = ax < 0.38 ? uShirt : uSkin; }          // brate: maneca scurta, apoi piele
        else if (y > 1.47 && ax < 0.085) col = uSkin;                            // gat (umerii raman in tricou)
        else if (y > 0.97) col = uShirt;                                         // tricou
        else if (y > 0.74) col = uShorts;                                        // sort
        else if (y > 0.53) col = uSkin;                                          // genunchi / coapsa
        else if (y > 0.085) col = uSocks;                                        // jambiere
        else col = uBoot;                                                        // ghete
        // detalii de echipament: guler, mansete, numar pe spate, emblema, dungi pe sort, banda la jambiere, cute de material
        bool shirt = ax <= 0.2 && y > 0.97 && !(y > 1.47 && ax < 0.085);
        if (shirt && y > 1.455 && ax < 0.075) col = uTrim;                                   // guler
        if (ax > 0.36 && ax < 0.38 && y > 1.2) col = uTrim;                                          // marginea manecii
        if (shirt && vBind.z < -0.02 && ax < 0.14 && y > 1.12 && y < 1.4) {                          // numarul pe spate
          vec4 n = texture2D(uNum, vec2(0.5 - vBind.x / 0.28, (y - 1.12) / 0.28));
          col = mix(col, n.rgb, n.a);
        }
        if (shirt && vBind.z > 0.03 && length(vec2(vBind.x - 0.075, y - 1.36)) < 0.016) col = uTrim;  // emblema pe piept
        if (y > 0.74 && y <= 0.97 && ax > 0.15 && ax < 0.175) col = uTrim;                           // dunga pe sort
        if (y > 0.47 && y <= 0.53) col = mix(uSocks, vec3(1.0), 0.75);                               // banda de sus a jambierelor
        if (shirt) col *= 0.94 + 0.06 * sin(vBind.x * 60.0 + y * 9.0);                                // cute fine in material
        vec4 diffuseColor = vec4( col, opacity );`);
  };
  m.customProgramCacheKey = () => 'kit';
  return m;
}

export function makeMannequin(c) {
  const root = SkeletonUtils.clone(gltf.scene);
  const mat = kitMaterial(c);
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true; o.frustumCulled = false;
    o.material = mat;
  });
  const mixer = new THREE.AnimationMixer(root), acts = {};
  for (const n of ['idle', 'walk', 'run']) {
    const clip = gltf.animations.find((a) => a.name === n);
    if (!clip) continue;
    const a = mixer.clipAction(clip); a.play(); a.time = Math.random() * clip.duration; a.setEffectiveWeight(n === 'idle' ? 1 : 0);
    acts[n] = a;
  }
  const bone = (name) => { let b = null; root.traverse((o) => { if (!b && o.isBone && o.name.endsWith(name)) b = o; }); return b; };
  const bones = { rUpLeg: bone('RightUpLeg'), rLeg: bone('RightLeg'), lUpLeg: bone('LeftUpLeg'), lArm: bone('LeftArm'), rArm: bone('RightArm'), spine: bone('Spine'), head: bone('Head'),
    lFore: bone('LeftForeArm'), rFore: bone('RightForeArm'), lHand: bone('LeftHand'), rHand: bone('RightHand'), spine2: bone('Spine2'), neck: bone('Neck') };
  return { root, mixer, acts, bones, scale: baseScale, head: null, headCorr: null };
}

// pune capul jucatorului pe manechin: capul manechinului e ascuns (os micsorat), iar capul nostru urmeaza osul capului
const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _gq = new THREE.Quaternion();
export function attachHead(m, head, group) {
  m.head = head; group.add(head);
  m.root.updateMatrixWorld(true);
  m.bones.head.getWorldQuaternion(_q); group.getWorldQuaternion(_gq);
  m.headCorr = _gq.clone().invert().multiply(_q).invert();        // in poza de baza capul priveste inainte
}
function placeHead(m) {
  const hb = m.bones.head, grp = m.head.parent;
  hb.scale.setScalar(0.001);                                      // ascundem capul de manechin
  m.root.updateMatrixWorld(true);
  hb.getWorldPosition(_v); grp.worldToLocal(_v);
  hb.getWorldQuaternion(_q); grp.getWorldQuaternion(_gq);
  m.head.quaternion.copy(_gq.invert().multiply(_q)).multiply(m.headCorr);
  m.head.position.copy(_v).add(new THREE.Vector3(0, 0.085, 0.01).applyQuaternion(m.head.quaternion));
}

// amesteca animatiile dupa viteza (m/s): sta -> merge -> alearga
export function animateMannequin(m, sp, dt) {
  const wIdle = Math.max(0, 1 - sp / 1.0), wRun = Math.min(1, Math.max(0, (sp - 2.2) / 2.3)), wWalk = Math.max(0, 1 - wIdle - wRun);
  if (m.acts.idle) m.acts.idle.setEffectiveWeight(wIdle);
  if (m.acts.walk) { m.acts.walk.setEffectiveWeight(wWalk); m.acts.walk.timeScale = Math.min(1.6, Math.max(0.6, sp / 1.6)); }
  if (m.acts.run) { m.acts.run.setEffectiveWeight(wRun); m.acts.run.timeScale = Math.min(1.5, Math.max(0.7, sp / 6.5)); }
  m.mixer.update(dt);
}
// intoarce un os ca sa arate intr-o directie data (in lume), oricum ar fi asezate axele lui
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _dq = new THREE.Quaternion(), _pq = new THREE.Quaternion(), _bq = new THREE.Quaternion();
function pointBone(bone, child, dir, w) {
  bone.getWorldPosition(_a); child.getWorldPosition(_b);
  const cur = _b.sub(_a).normalize();
  _dq.setFromUnitVectors(cur, dir); if (w < 1) _dq.slerp(new THREE.Quaternion(), 1 - w);
  bone.getWorldQuaternion(_bq); _bq.premultiply(_dq);
  bone.parent.getWorldQuaternion(_pq); bone.quaternion.copy(_pq.invert().multiply(_bq));
  bone.updateMatrixWorld(true);
}
// portarul plonjeaza: bratele intinse peste cap (in prelungirea corpului), spre minge
export function armsUp(m, w = 1) {
  const b = m.bones; if (!b.lArm || !b.lFore || !b.spine2 || !b.neck) return;
  m.root.updateMatrixWorld(true);
  b.spine2.getWorldPosition(_a); b.neck.getWorldPosition(_b);
  const up = _b.clone().sub(_a).normalize();
  for (const [arm, fore, hand] of [[b.lArm, b.lFore, b.lHand], [b.rArm, b.rFore, b.rHand]]) {
    pointBone(arm, fore, up, w); if (hand) pointBone(fore, hand, up, w);
  }
}
export function afterPose(m) { if (m.head && m.bones.head) placeHead(m); }   // dupa ce am modificat oasele (sut, braziliana)

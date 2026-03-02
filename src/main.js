import './style.css';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { CognitiveSceneEngine } from './algorithms/cognitiveSceneEngine.js';

// --- Utility: Particle Texture ---
function createParticleTexture() {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(size/2, size/2, 0, size/2, size/2, size/2);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.2, 'rgba(255,255,255,0.8)');
  gradient.addColorStop(0.5, 'rgba(255,255,255,0.15)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  return texture;
}

const KaleidoscopeShader = {
  uniforms: {
    tDiffuse: { value: null },
    sides: { value: 6.0 },
    angle: { value: 0.0 },
    mixAmount: { value: 0.0 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float sides;
    uniform float angle;
    uniform float mixAmount;
    varying vec2 vUv;
    void main() {
      if (mixAmount <= 0.0) {
        gl_FragColor = texture2D(tDiffuse, vUv);
        return;
      }
      vec2 p = vUv - 0.5;
      float r = length(p);
      float a = atan(p.y, p.x) + angle;
      float tau = 6.28318530718;
      a = mod(a, tau / sides);
      a = abs(a - tau / sides / 2.0);
      p = r * vec2(cos(a), sin(a));
      vec4 raw = texture2D(tDiffuse, vUv);
      vec4 kaleido = texture2D(tDiffuse, p + 0.5);
      gl_FragColor = mix(raw, kaleido, mixAmount);
    }
  `,
};

const ui = {
  file: document.querySelector('#audioFile'),
  playPause: document.querySelector('#playPause'),
  record: document.querySelector('#record'),
  intensity: document.querySelector('#intensity'),
  hueShift: document.querySelector('#hueShift'),
  bloomToggle: document.querySelector('#bloomToggle'),
  sceneSelect: document.querySelector('#sceneSelect'),
  autoSwitch: document.querySelector('#autoSwitch'),
  recBitrate: document.querySelector('#recBitrate'),
  recIndicator: document.querySelector('#recordingIndicator'),
  status: document.querySelector('#status'),
  telemetry: document.querySelector('#telemetry'),
  tabs: document.querySelectorAll('.tab-btn'),
  tabContents: document.querySelectorAll('.tab-content'),
};

ui.tabs.forEach((tab) => {
  tab.addEventListener('click', () => {
    ui.tabs.forEach((t) => t.classList.remove('active'));
    ui.tabContents.forEach((c) => c.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById(`tab-${tab.dataset.tab}`)?.classList.add('active');
  });
});

const canvas = document.querySelector('#viz');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x020307, 0.06);

const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 200);
camera.position.set(0, 0, 15);

const composer = new EffectComposer(renderer);
const renderPass = new RenderPass(scene, camera);
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  0.65, // strength
  0.4, // radius
  0.3  // threshold
);
const kaleidoscopePass = new ShaderPass(KaleidoscopeShader);
composer.addPass(renderPass);
composer.addPass(bloomPass);
composer.addPass(kaleidoscopePass);

const particleTexture = createParticleTexture();

// --- Primary Particle System (The Hero) ---
const particleCount = 25000;
const particleGeo = new THREE.BufferGeometry();
const particlePositions = new Float32Array(particleCount * 3);
const particleBase = new Float32Array(particleCount * 3);
const particleSeeds = new Float32Array(particleCount);

for (let i = 0; i < particleCount; i += 1) {
  const i3 = i * 3;
  const radius = 2.0 + Math.pow(Math.random(), 2) * 15.0;
  const theta = Math.random() * Math.PI * 2;
  const phi = Math.acos(2 * Math.random() - 1);

  particlePositions[i3] = radius * Math.sin(phi) * Math.cos(theta);
  particlePositions[i3 + 1] = radius * Math.sin(phi) * Math.sin(theta);
  particlePositions[i3 + 2] = radius * Math.cos(phi);

  particleBase[i3] = particlePositions[i3];
  particleBase[i3 + 1] = particlePositions[i3 + 1];
  particleBase[i3 + 2] = particlePositions[i3 + 2];
  particleSeeds[i] = Math.random() * Math.PI * 2;
}

particleGeo.setAttribute('position', new THREE.BufferAttribute(particlePositions, 3));
const particleMat = new THREE.PointsMaterial({
  color: 0xffffff,
  size: 0.18,
  map: particleTexture,
  transparent: true,
  opacity: 0.6,
  blending: THREE.AdditiveBlending,
  depthWrite: false,
});
const particles = new THREE.Points(particleGeo, particleMat);
scene.add(particles);

// --- Background Depth Layer ---
const bgCount = 5000;
const bgGeo = new THREE.BufferGeometry();
const bgPos = new Float32Array(bgCount * 3);
for(let i=0; i<bgCount; i++) {
  const i3 = i*3;
  const r = 40 + Math.random() * 60;
  const t = Math.random() * Math.PI * 2;
  const p = Math.acos(2 * Math.random() - 1);
  bgPos[i3] = r * Math.sin(p) * Math.cos(t);
  bgPos[i3+1] = r * Math.sin(p) * Math.sin(t);
  bgPos[i3+2] = r * Math.cos(p);
}
bgGeo.setAttribute('position', new THREE.BufferAttribute(bgPos, 3));
const bgMat = new THREE.PointsMaterial({ color: 0x444466, size: 0.25, map: particleTexture, transparent: true, opacity: 0.2 });
const bgParticles = new THREE.Points(bgGeo, bgMat);
scene.add(bgParticles);

// --- Ring (Auxiliary) ---
const spectrumSegments = 128;
const ringGeo = new THREE.BufferGeometry();
const ringPositions = new Float32Array((spectrumSegments + 1) * 3);
ringGeo.setAttribute('position', new THREE.BufferAttribute(ringPositions, 3));
const ringMat = new THREE.LineBasicMaterial({ color: 0x99ffcf, transparent: true, opacity: 0.12 });
const ring = new THREE.LineLoop(ringGeo, ringMat);
scene.add(ring);

const internalState = {
  hue: 0.6,
  cameraZ: 15,
  bloomStrength: 0.65,
  rotX: 0, rotY: 0, rotZ: 0
};

let audioCtx, analyser, frequencyData, currentURL;
let mediaRecorder, recordedChunks = [];
const audio = new Audio();
audio.preload = 'auto';
audio.crossOrigin = 'anonymous';

const sceneEngine = new CognitiveSceneEngine({ initialScene: 'embodiment', minSceneHoldSec: 10 });
let currentSceneId = 'embodiment';

function switchScene(nextSceneId, fromUser, nowSec) {
  if (!nextSceneId || currentSceneId === nextSceneId) return;
  currentSceneId = nextSceneId;
  ui.sceneSelect.value = nextSceneId;
  if (fromUser) sceneEngine.setScene(nextSceneId, nowSec);
  ui.status.textContent = `Scene: ${nextSceneId.toUpperCase()}`;
}

const scenes = {
  embodiment: {
    update(time, intensity, features) {
      const pos = particleGeo.attributes.position.array;
      const bScale = features.bass * 6.0 * intensity;
      const pulse = 1.0 + Math.sin(time * 2.0) * 0.1 * features.beatConfidence;
      for (let i = 0; i < particleCount; i += 1) {
        const i3 = i * 3;
        const s = particleSeeds[i];
        const amp = 1.0 + (bScale * 0.08) * Math.sin(time * 0.4 + s);
        pos[i3] = THREE.MathUtils.lerp(pos[i3], particleBase[i3] * amp * pulse, 0.08);
        pos[i3+1] = THREE.MathUtils.lerp(pos[i3+1], particleBase[i3+1] * amp * pulse, 0.08);
        pos[i3+2] = THREE.MathUtils.lerp(pos[i3+2], particleBase[i3+2] * amp * pulse, 0.08);
      }
      particleGeo.attributes.position.needsUpdate = true;
      internalState.rotY += 0.001 + features.mid * 0.01;
      kaleidoscopePass.uniforms.mixAmount.value = THREE.MathUtils.lerp(kaleidoscopePass.uniforms.mixAmount.value, 0.0, 0.04);
    }
  },
  abstraction: {
    update(time, intensity, features) {
      const pos = particleGeo.attributes.position.array;
      const power = (features.treble + features.centroid) * 8.0 * intensity;
      for (let i = 0; i < particleCount; i += 1) {
        const i3 = i * 3;
        const s = particleSeeds[i];
        // Digital lattice alignment
        const gridX = Math.round(particleBase[i3] / 2) * 2;
        const gridY = Math.round(particleBase[i3+1] / 2) * 2;
        const drift = Math.sin(time + s) * power * 0.1;
        pos[i3] = THREE.MathUtils.lerp(pos[i3], gridX + drift, 0.06);
        pos[i3+1] = THREE.MathUtils.lerp(pos[i3+1], gridY + drift, 0.06);
        pos[i3+2] = THREE.MathUtils.lerp(pos[i3+2], particleBase[i3+2] * 0.5, 0.06);
      }
      particleGeo.attributes.position.needsUpdate = true;
      internalState.rotZ += 0.005 + features.treble * 0.04;
      kaleidoscopePass.uniforms.mixAmount.value = THREE.MathUtils.lerp(kaleidoscopePass.uniforms.mixAmount.value, 0.7, 0.05);
      kaleidoscopePass.uniforms.sides.value = 6 + Math.floor(features.centroid * 12);
      kaleidoscopePass.uniforms.angle.value += 0.008;
    }
  },
  dissolution: {
    update(time, intensity, features) {
      const pos = particleGeo.attributes.position.array;
      const flow = (0.5 + features.mid * 4.0) * intensity;
      for (let i = 0; i < particleCount; i += 1) {
        const i3 = i * 3;
        const s = particleSeeds[i];
        const r = Math.sqrt(pos[i3]**2 + pos[i3+1]**2);
        const theta = Math.atan2(pos[i3+1], pos[i3]) + flow * 0.01;
        pos[i3] = Math.cos(theta) * r + Math.sin(time*0.5 + s) * 0.05;
        pos[i3+1] = Math.sin(theta) * r + Math.cos(time*0.5 + s) * 0.05;
        pos[i3+2] += Math.sin(time * 0.3 + s) * flow * 0.04;
        if (Math.abs(pos[i3+2]) > 20) pos[i3+2] *= -0.95;
      }
      particleGeo.attributes.position.needsUpdate = true;
      internalState.rotX += 0.002 + features.flux * 0.01;
      kaleidoscopePass.uniforms.mixAmount.value = THREE.MathUtils.lerp(kaleidoscopePass.uniforms.mixAmount.value, 0.35, 0.03);
    }
  }
};

const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const time = clock.getElapsedTime();
  const intensity = Number(ui.intensity.value);
  if (analyser) analyser.getByteFrequencyData(frequencyData);

  const analysis = sceneEngine.update({
    frequencyData, sampleRate: audioCtx?.sampleRate, nowSec: time,
    isPlaying: Boolean(analyser && !audio.paused),
    autoEnabled: ui.autoSwitch.checked, manualSceneId: ui.sceneSelect.value,
  });

  if (analysis.sceneId !== currentSceneId) switchScene(analysis.sceneId, false, time);
  const f = analysis.features;
  scenes[currentSceneId].update(time, intensity, f);

  // Global Polish
  const hShift = Number(ui.hueShift.value) / 360;
  internalState.hue = THREE.MathUtils.lerp(internalState.hue, (f.centroid * 0.7 + hShift + time * 0.005 + 1) % 1, 0.04);
  particleMat.color.setHSL(internalState.hue, 0.85, 0.65);
  particleMat.opacity = 0.35 + f.total * 0.65;
  
  const bg = new THREE.Color().setHSL((internalState.hue + 0.5) % 1, 0.25, 0.03 + f.total * 0.04);
  renderer.setClearColor(bg, 1);
  scene.fog.color.copy(bg);

  particles.rotation.set(internalState.rotX, internalState.rotY, internalState.rotZ);
  bgParticles.rotation.y += 0.0002;
  
  const targetZ = 15 - f.bass * 3.5 * intensity - f.onset * 1.5;
  internalState.cameraZ = THREE.MathUtils.lerp(internalState.cameraZ, targetZ, 0.08);
  camera.position.z = internalState.cameraZ;

  bloomPass.enabled = ui.bloomToggle.checked;
  const targetBloom = 0.3 + f.treble * 1.2 + f.flux * 1.0;
  internalState.bloomStrength = THREE.MathUtils.lerp(internalState.bloomStrength, targetBloom, 0.1);
  bloomPass.strength = internalState.bloomStrength;

  composer.render();
  if (ui.telemetry) ui.telemetry.textContent = `SCENE: ${currentSceneId.toUpperCase()} | BPM: ${Math.round(analysis.bpm) || '--'} | CONF: ${analysis.beatConfidence.toFixed(2)}`;
}

// Audio/Rec Event Hooks (Existing Logic preserved)
ui.file.addEventListener('change', () => {
  const [file] = ui.file.files; if (!file) return;
  ensureAudioGraph();
  if (currentURL) URL.revokeObjectURL(currentURL);
  currentURL = URL.createObjectURL(file);
  audio.src = currentURL; audio.load();
  ui.playPause.disabled = false; ui.record.disabled = false;
});
ui.playPause.addEventListener('click', async () => {
  ensureAudioGraph(); if (audioCtx.state === 'suspended') await audioCtx.resume();
  if (audio.paused) { await audio.play(); ui.playPause.textContent = 'Pause'; }
  else { audio.pause(); ui.playPause.textContent = 'Play'; }
});
ui.record.addEventListener('click', async () => {
  if (mediaRecorder?.state === 'recording') { mediaRecorder.stop(); return; }
  ensureAudioGraph();
  const stream = new MediaStream();
  canvas.captureStream(60).getVideoTracks().forEach(t => stream.addTrack(t));
  const capture = audio.captureStream || audio.mozCaptureStream;
  if (capture) capture.call(audio).getAudioTracks().forEach(t => stream.addTrack(t));
  mediaRecorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9,opus', videoBitsPerSecond: Number(ui.recBitrate.value || 12) * 1_000_000 });
  recordedChunks = [];
  mediaRecorder.ondataavailable = e => e.data.size && recordedChunks.push(e.data);
  mediaRecorder.onstop = () => {
    ui.recIndicator.classList.add('hidden'); ui.record.textContent = 'Start Recording';
    const blob = new Blob(recordedChunks, { type: 'video/webm' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `viz-${Date.now()}.webm`; a.click();
  };
  mediaRecorder.start(250);
  ui.recIndicator.classList.remove('hidden'); ui.record.textContent = 'Stop Recording';
});
function ensureAudioGraph() {
  if (audioCtx) return;
  audioCtx = new window.AudioContext();
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 2048;
  const source = audioCtx.createMediaElementSource(audio);
  source.connect(analyser); analyser.connect(audioCtx.destination);
  frequencyData = new Uint8Array(analyser.frequencyBinCount);
}
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight); composer.setSize(window.innerWidth, window.innerHeight);
});
animate();

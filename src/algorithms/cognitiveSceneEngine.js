const SCENE_IDS = ['embodiment', 'abstraction', 'dissolution'];

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

function lerp(current, target, alpha) {
  return current + (target - current) * alpha;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return sorted[mid];
}

export class CognitiveSceneEngine {
  constructor(options = {}) {
    this.sceneId = options.initialScene || 'embodiment';
    this.minSceneHoldSec = options.minSceneHoldSec ?? 9;
    this.switchMargin = options.switchMargin ?? 0.075;

    this.prevBins = null;
    this.onsetTimes = [];
    this.lastOnsetSec = -1000;
    this.lastSceneSwitchSec = 0;

    this.fluxMean = 0;
    this.fluxDev = 0;
    this.bpm = 0;
    this.beatConfidence = 0;

    this.features = {
      bass: 0,
      mid: 0,
      treble: 0,
      total: 0,
      centroid: 0,
      flux: 0,
      onset: 0,
      entropy: 0,
    };

    this.sceneScores = {
      embodiment: 0,
      abstraction: 0,
      dissolution: 0,
    };
  }

  setScene(sceneId, nowSec = 0) {
    if (!SCENE_IDS.includes(sceneId)) return;
    this.sceneId = sceneId;
    this.lastSceneSwitchSec = nowSec;
  }

  decayWhenIdle() {
    this.features.bass *= 0.96;
    this.features.mid *= 0.96;
    this.features.treble *= 0.96;
    this.features.total *= 0.96;
    this.features.centroid *= 0.98;
    this.features.flux *= 0.9;
    this.features.onset *= 0.85;
    this.features.entropy = lerp(this.features.entropy, 0.35, 0.05);
    this.beatConfidence *= 0.9;
    this.bpm *= 0.96;
  }

  update({
    frequencyData,
    sampleRate,
    nowSec,
    isPlaying,
    autoEnabled,
    manualSceneId,
  }) {
    let switched = false;

    if (!isPlaying || !frequencyData?.length || !sampleRate) {
      this.decayWhenIdle();
      if (!autoEnabled && manualSceneId && manualSceneId !== this.sceneId) {
        this.setScene(manualSceneId, nowSec);
        switched = true;
      }
      return this.snapshot(switched);
    }

    const len = frequencyData.length;
    if (!this.prevBins || this.prevBins.length !== len) {
      this.prevBins = new Float32Array(len);
    }

    const nyquist = sampleRate / 2;
    const toBin = (hz) => {
      const idx = Math.floor((hz / nyquist) * len);
      return Math.min(len - 1, Math.max(0, idx));
    };
    const binBassA = toBin(20);
    const binBassB = toBin(250);
    const binMidA = toBin(250);
    const binMidB = toBin(2200);
    const binTrebleA = toBin(2200);
    const binTrebleB = toBin(12000);

    let bassSum = 0;
    let bassN = 0;
    let midSum = 0;
    let midN = 0;
    let trebleSum = 0;
    let trebleN = 0;
    let total = 0;
    let weighted = 0;
    let magSum = 0;
    let flux = 0;

    for (let i = 0; i < len; i += 1) {
      const mag = frequencyData[i] / 255;
      total += mag;
      weighted += i * mag;
      magSum += mag;

      const diff = mag - this.prevBins[i];
      if (diff > 0) flux += diff;
      this.prevBins[i] = mag;

      if (i >= binBassA && i <= binBassB) {
        bassSum += mag;
        bassN += 1;
      } else if (i >= binMidA && i <= binMidB) {
        midSum += mag;
        midN += 1;
      } else if (i >= binTrebleA && i <= binTrebleB) {
        trebleSum += mag;
        trebleN += 1;
      }
    }

    total /= len;
    flux /= len;
    const centroid = magSum > 0 ? (weighted / magSum) / len : 0;
    const bass = bassN ? bassSum / bassN : 0;
    const mid = midN ? midSum / midN : 0;
    const treble = trebleN ? trebleSum / trebleN : 0;

    let entropy = 0;
    if (magSum > 0) {
      for (let i = 0; i < len; i += 1) {
        const p = (frequencyData[i] / 255) / magSum;
        if (p > 0) entropy -= p * Math.log(p);
      }
      entropy /= Math.log(len);
    }

    this.fluxMean = lerp(this.fluxMean, flux, 0.1);
    this.fluxDev = lerp(this.fluxDev, Math.abs(flux - this.fluxMean), 0.1);
    const onsetThreshold = this.fluxMean + this.fluxDev * 1.6;
    const isOnset = flux > onsetThreshold && (nowSec - this.lastOnsetSec) > 0.2;

    let onsetTarget = 0;
    if (isOnset) {
      onsetTarget = 1;
      this.lastOnsetSec = nowSec;
      this.onsetTimes.push(nowSec);
      if (this.onsetTimes.length > 24) {
        this.onsetTimes.shift();
      }
    }

    const intervals = [];
    for (let i = 1; i < this.onsetTimes.length; i += 1) {
      const dt = this.onsetTimes[i] - this.onsetTimes[i - 1];
      if (dt >= 0.28 && dt <= 1.2) intervals.push(dt);
    }

    if (intervals.length >= 3) {
      const med = median(intervals);
      const bpmRaw = med > 0 ? 60 / med : 0;
      this.bpm = lerp(this.bpm || bpmRaw, bpmRaw, 0.12);

      const mean = intervals.reduce((acc, v) => acc + v, 0) / intervals.length;
      const variance =
        intervals.reduce((acc, v) => acc + (v - mean) ** 2, 0) / intervals.length;
      const cv = Math.sqrt(variance) / (mean || 1);
      const stability = clamp01(1 - cv * 2.2);
      const sampleScore = clamp01(intervals.length / 8);
      this.beatConfidence = lerp(this.beatConfidence, stability * sampleScore, 0.16);
    } else {
      this.bpm = lerp(this.bpm, 0, 0.02);
      this.beatConfidence = lerp(this.beatConfidence, 0, 0.04);
    }

    this.features.bass = lerp(this.features.bass, bass, 0.2);
    this.features.mid = lerp(this.features.mid, mid, 0.2);
    this.features.treble = lerp(this.features.treble, treble, 0.2);
    this.features.total = lerp(this.features.total, total, 0.2);
    this.features.centroid = lerp(this.features.centroid, centroid, 0.14);
    this.features.flux = lerp(this.features.flux, flux, 0.25);
    this.features.onset = clamp01(lerp(this.features.onset, onsetTarget, 0.35));
    this.features.entropy = lerp(this.features.entropy, entropy, 0.08);

    this.sceneScores.embodiment = clamp01(
      this.features.bass * 0.58 +
        this.features.onset * 0.5 +
        this.beatConfidence * 0.28 +
        (1 - this.features.entropy) * 0.2,
    );
    this.sceneScores.abstraction = clamp01(
      this.features.centroid * 0.48 +
        this.features.treble * 0.34 +
        this.features.entropy * 0.34 +
        this.features.flux * 0.24,
    );
    this.sceneScores.dissolution = clamp01(
      this.features.mid * 0.46 +
        this.features.flux * 0.38 +
        this.features.total * 0.2 +
        (1 - this.beatConfidence) * 0.22,
    );

    if (autoEnabled) {
      let bestScene = this.sceneId;
      let bestScore = this.sceneScores[this.sceneId];
      for (const sceneId of SCENE_IDS) {
        const score = this.sceneScores[sceneId];
        if (score > bestScore) {
          bestScore = score;
          bestScene = sceneId;
        }
      }
      const currentScore = this.sceneScores[this.sceneId];
      const canSwitch = (nowSec - this.lastSceneSwitchSec) >= this.minSceneHoldSec;
      if (
        canSwitch &&
        bestScene !== this.sceneId &&
        bestScore > (currentScore + this.switchMargin)
      ) {
        this.sceneId = bestScene;
        this.lastSceneSwitchSec = nowSec;
        switched = true;
      }
    } else if (manualSceneId && manualSceneId !== this.sceneId) {
      this.setScene(manualSceneId, nowSec);
      switched = true;
    }

    return this.snapshot(switched);
  }

  snapshot(switched) {
    return {
      switched,
      sceneId: this.sceneId,
      bpm: this.bpm > 1 ? this.bpm : 0,
      beatConfidence: this.beatConfidence,
      features: { ...this.features },
      sceneScores: { ...this.sceneScores },
    };
  }
}

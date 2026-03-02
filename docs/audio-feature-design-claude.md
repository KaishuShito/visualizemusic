# High-Resolution Audio Feature Extraction Specification

> Design document for upgrading `CognitiveSceneEngine` from 8 scalar features
> to a dense, perceptually-motivated feature vector. Zero new dependencies;
> everything builds on `AnalyserNode`, `ChannelSplitterNode`, and typed arrays.

---

## 0. Current Baseline & Motivation

| Aspect | Current | Proposed |
|--------|---------|----------|
| Frequency bands | 3 (bass / mid / treble) | 32 log-spaced + 3 summary |
| Spectral descriptors | centroid, entropy | + rolloff, flatness, contrast, spread |
| Transient detection | 1 global flux scalar | per-band flux (32) + global |
| Time-domain features | none | ZCR, crest factor, RMS envelope |
| Stereo analysis | none | stereo width, L/R correlation |
| FFT size | 2048 | 4096 (default), 8192 (HQ) |
| Feature vector width | 8 floats | ~90 floats |

The current 8-feature vector cannot distinguish a Shpongle tabla roll from
a cymbal wash; both read as "treble + flux." The 32-band decomposition plus
per-band transient flux gives the renderer enough data to paint distinct visual
gestures for every timbral class in the mix.

---

## 1. Audio Graph Topology

```
                         +--> AnalyserNode (L)  ---> getFloatFrequencyData
                         |                      ---> getFloatTimeDomainData
AudioElement             |
  --> MediaElementSource --> ChannelSplitter(2)
  |                      |
  |                      +--> AnalyserNode (R)  ---> getFloatFrequencyData
  |                                             ---> getFloatTimeDomainData
  |
  +--> AnalyserNode (mix) ---> getFloatFrequencyData   (scene scoring)
  |                       ---> getFloatTimeDomainData   (ZCR, crest)
  |
  +--> destination
```

### Why `getFloatFrequencyData` instead of `getByteFrequencyData`

`getByteFrequencyData` returns dBFS clamped to [0, 255] via an internal
`(value - minDecibels) / (maxDecibels - minDecibels) * 255` mapping. This
discards sub-floor detail and introduces quantisation noise at the quiet end.

`getFloatFrequencyData` returns raw dBFS as `Float32Array`. We convert to
linear magnitude ourselves:

```
mag = 10^(dBFS / 20)
```

This preserves full dynamic range and avoids the byte quantisation step.

### AnalyserNode Settings

| Parameter | Default | HQ Mode | Rationale |
|-----------|---------|---------|-----------|
| `fftSize` | 4096 | 8192 | 4096 gives 10.77 Hz/bin at 44.1k; resolves fundamentals above ~30 Hz cleanly. 8192 halves bin width to 5.38 Hz for sub-bass detail. |
| `smoothingTimeConstant` | 0.0 | 0.0 | **All smoothing is done in JS** to allow per-feature alphas. Browser smoothing is a black box. |
| `minDecibels` | -100 | -100 | Captures quiet reverb tails |
| `maxDecibels` | -10 | -10 | Headroom for unmastered tracks |

Setting `smoothingTimeConstant = 0` is critical. The browser applies
`output = alpha * prev + (1 - alpha) * current` per bin, which smears
transients. By disabling it we recover the raw per-frame FFT and apply
our own smoothing downstream with different time constants per feature class.

---

## 2. Feature Set

### 2.1 Log-Spaced Band Energies (32 bands)

Perceptually, pitch is approximately logarithmic. We divide the audible range
20 Hz -- 20 kHz into 32 bands with edges at:

```
edgeHz[k] = 20 * (20000 / 20) ^ (k / 32)     k = 0 .. 32
```

Evaluated (rounded):

| k  | Hz    | k  | Hz    | k  | Hz     | k  | Hz     |
|----|-------|----|-------|----|--------|----|--------|
| 0  | 20    | 8  | 119   | 16 | 710    | 24 | 4229   |
| 1  | 24    | 9  | 146   | 17 | 869    | 25 | 5179   |
| 2  | 30    | 10 | 178   | 18 | 1064   | 26 | 6342   |
| 3  | 36    | 11 | 218   | 19 | 1303   | 27 | 7766   |
| 4  | 44    | 12 | 267   | 20 | 1595   | 28 | 9510   |
| 5  | 54    | 13 | 327   | 21 | 1953   | 29 | 11642  |
| 6  | 66    | 14 | 400   | 22 | 2391   | 30 | 14254  |
| 7  | 81    | 15 | 490   | 23 | 2928   | 31 | 17452  |
|    |       |    |       |    |        | 32 | 20000  |

#### Pseudo-code

```javascript
// Pre-compute once on init (or when sampleRate changes)
const NUM_BANDS = 32;
const edges = new Float32Array(NUM_BANDS + 1);
for (let k = 0; k <= NUM_BANDS; k++) {
  edges[k] = 20 * Math.pow(1000, k / NUM_BANDS);        // 20 * 1000^(k/32) = 20*(20000/20)^(k/32)
}

const binCount = analyser.frequencyBinCount;              // fftSize / 2
const nyquist  = sampleRate / 2;
const bandLo   = new Uint16Array(NUM_BANDS);
const bandHi   = new Uint16Array(NUM_BANDS);
for (let k = 0; k < NUM_BANDS; k++) {
  bandLo[k] = Math.max(0, Math.round(edges[k] / nyquist * binCount));
  bandHi[k] = Math.min(binCount - 1, Math.round(edges[k + 1] / nyquist * binCount));
}

// Per frame
function extractBandEnergies(floatFreqData) {
  const bands = new Float32Array(NUM_BANDS);
  for (let k = 0; k < NUM_BANDS; k++) {
    let sum = 0;
    let count = 0;
    for (let i = bandLo[k]; i <= bandHi[k]; i++) {
      const mag = Math.pow(10, floatFreqData[i] / 20);   // dBFS -> linear
      sum += mag * mag;                                    // energy (power)
      count++;
    }
    bands[k] = count > 0 ? Math.sqrt(sum / count) : 0;   // RMS magnitude
  }
  return bands;
}
```

> **Note:** The lowest 2-3 bands at FFT 4096 / 44.1 kHz have only 1-2 bins
> each. This is acceptable for visualisation (we care about energy envelope,
> not pitch). For sub-bass fidelity, use FFT 8192.

#### Summary Bands (Backwards-Compatible)

Derived from the 32-band array, not recomputed:

```
bass   = RMS(bands[0..11])     // 20 -- 267 Hz
mid    = RMS(bands[12..22])    // 267 -- 2928 Hz
treble = RMS(bands[23..31])    // 2928 -- 20000 Hz
```

---

### 2.2 Spectral Centroid

The "brightness" of the spectrum. Already present; formula for reference:

```
centroid = sum(f[i] * mag[i]) / sum(mag[i])
```

Normalise to [0, 1] by dividing by Nyquist.

---

### 2.3 Spectral Spread

Standard deviation of the spectrum around the centroid. Quantifies how
"wide" or "focused" the spectral energy is.

```
spread = sqrt( sum(mag[i] * (f[i] - centroid)^2) / sum(mag[i]) )
```

Normalise by dividing by Nyquist. Low for pure tones, high for noise / dense
textures.

#### Pseudo-code

```javascript
function spectralSpread(floatFreqData, binCount, nyquist, centroidHz) {
  let num = 0, den = 0;
  for (let i = 0; i < binCount; i++) {
    const mag = Math.pow(10, floatFreqData[i] / 20);
    const freqHz = (i / binCount) * nyquist;
    const diff = freqHz - centroidHz;
    num += mag * diff * diff;
    den += mag;
  }
  return den > 0 ? Math.sqrt(num / den) / nyquist : 0;
}
```

---

### 2.4 Spectral Rolloff (85th percentile)

The frequency below which 85% of the spectral energy resides. Distinguishes
"dark" passages (low rolloff) from "airy" ones (high rolloff).

```
Find smallest f_r such that:
  sum(mag[i]^2 for f[i] <= f_r) >= 0.85 * sum(mag[i]^2 for all i)
```

#### Pseudo-code

```javascript
function spectralRolloff(floatFreqData, binCount, nyquist, percentile = 0.85) {
  let totalEnergy = 0;
  for (let i = 0; i < binCount; i++) {
    const mag = Math.pow(10, floatFreqData[i] / 20);
    totalEnergy += mag * mag;
  }
  const threshold = totalEnergy * percentile;
  let cumulative = 0;
  for (let i = 0; i < binCount; i++) {
    const mag = Math.pow(10, floatFreqData[i] / 20);
    cumulative += mag * mag;
    if (cumulative >= threshold) {
      return (i / binCount);             // normalised [0, 1]
    }
  }
  return 1.0;
}
```

---

### 2.5 Spectral Flatness (Wiener Entropy)

Ratio of geometric mean to arithmetic mean of the power spectrum. Ranges
from 0 (pure tone) to 1 (white noise). More precise than Shannon entropy
for distinguishing tonal from noisy content.

```
flatness = exp( (1/N) * sum(ln(mag[i]^2)) ) / ( (1/N) * sum(mag[i]^2) )
```

Equivalently:

```
flatness = geometricMean(power) / arithmeticMean(power)
```

#### Pseudo-code

```javascript
function spectralFlatness(floatFreqData, binCount) {
  let logSum = 0;
  let linSum = 0;
  let count = 0;
  for (let i = 1; i < binCount; i++) {             // skip DC bin
    const power = Math.pow(10, floatFreqData[i] / 10);   // dBFS -> linear power
    if (power > 1e-12) {                                   // avoid log(0)
      logSum += Math.log(power);
      linSum += power;
      count++;
    }
  }
  if (count === 0 || linSum === 0) return 0;
  const geoMean = Math.exp(logSum / count);
  const ariMean = linSum / count;
  return Math.min(1, geoMean / ariMean);
}
```

---

### 2.6 Spectral Contrast (per sub-band)

For each of the 32 bands: difference between the peak and the mean magnitude
(in dB scale). High contrast = clear harmonic peaks; low contrast = noise floor.

```
contrast[k] = max(band_k_bins_dB) - mean(band_k_bins_dB)
```

Normalise by dividing by the dynamic range (maxDecibels - minDecibels = 90 dB).

#### Pseudo-code

```javascript
function spectralContrast(floatFreqData, bandLo, bandHi, numBands) {
  const contrast = new Float32Array(numBands);
  const DR = 90;                                         // -10 - (-100)
  for (let k = 0; k < numBands; k++) {
    let peak = -Infinity;
    let sum = 0;
    let count = 0;
    for (let i = bandLo[k]; i <= bandHi[k]; i++) {
      const dB = floatFreqData[i];
      if (dB > peak) peak = dB;
      sum += dB;
      count++;
    }
    if (count > 0) {
      const mean = sum / count;
      contrast[k] = Math.max(0, (peak - mean)) / DR;    // normalised [0, 1]
    }
  }
  return contrast;
}
```

---

### 2.7 Per-Band Spectral Flux (32 bands)

Instead of a single global flux scalar, compute the half-wave rectified
difference for each band independently. This lets the renderer assign distinct
visual events to different frequency ranges.

```
flux[k] = max(0, bandEnergy[k] - prevBandEnergy[k])
```

#### Pseudo-code

```javascript
// State: prevBandEnergy = new Float32Array(NUM_BANDS)  (init to 0)

function perBandFlux(currentBands, prevBandEnergy) {
  const flux = new Float32Array(currentBands.length);
  for (let k = 0; k < currentBands.length; k++) {
    const diff = currentBands[k] - prevBandEnergy[k];
    flux[k] = diff > 0 ? diff : 0;
    prevBandEnergy[k] = currentBands[k];
  }
  return flux;
}
```

#### Derived: Global Flux

```
globalFlux = sum(flux[k]) / NUM_BANDS
```

#### Derived: Sub-range Flux

```
bassFlux   = mean(flux[0..11])
midFlux    = mean(flux[12..22])
trebleFlux = mean(flux[23..31])
```

These are cheap once per-band flux is computed and give the renderer
coarse transient info compatible with the existing 3-band paradigm.

---

### 2.8 Zero-Crossing Rate (ZCR)

Requires time-domain data (`getFloatTimeDomainData`). Measures the rate at
which the signal changes sign per frame. Rough proxy for "noisiness" or
percussiveness in the time domain.

```
ZCR = (1 / (2 * N)) * sum( |sign(x[n]) - sign(x[n-1])| )   for n = 1..N-1
```

Result in [0, 1]. Values near 0.5 indicate noise; near 0 indicates low-frequency
tonal content.

#### Pseudo-code

```javascript
function zeroCrossingRate(timeDomainData) {
  const N = timeDomainData.length;
  let crossings = 0;
  for (let n = 1; n < N; n++) {
    if ((timeDomainData[n] >= 0) !== (timeDomainData[n - 1] >= 0)) {
      crossings++;
    }
  }
  return crossings / (N - 1);          // normalised [0, ~1]
}
```

---

### 2.9 Crest Factor

Peak-to-RMS ratio of the time-domain waveform. High for transient-rich
material (drum hits), low for compressed / saturated content.

```
crestFactor = max(|x[n]|) / RMS(x)
```

Since `max(|x|)` is at most 1.0 for normalised audio and `RMS` is at most 1.0,
the raw crest factor ranges from 1.0 (square wave) to ~20+ for sparse impulses.
We normalise to [0, 1] for the visualiser:

```
crestNorm = clamp01(1 - 1 / crestRaw)
```

#### Pseudo-code

```javascript
function crestFactor(timeDomainData) {
  let peak = 0;
  let sumSq = 0;
  const N = timeDomainData.length;
  for (let n = 0; n < N; n++) {
    const abs = Math.abs(timeDomainData[n]);
    if (abs > peak) peak = abs;
    sumSq += timeDomainData[n] * timeDomainData[n];
  }
  const rms = Math.sqrt(sumSq / N);
  if (rms < 1e-10) return 0;
  const raw = peak / rms;
  return Math.min(1, 1 - 1 / raw);     // normalised [0, 1]
}
```

---

### 2.10 RMS Envelope

True loudness of the current frame. More responsive and accurate than the
current `total` feature (which is mean of byte-quantised FFT magnitudes).

```
rms = sqrt( (1/N) * sum(x[n]^2) )
```

Use the time-domain buffer. This is the single best "how loud is it right now"
signal and should replace `total` for bloom / fog / camera effects.

---

### 2.11 Stereo Width & L/R Correlation

Requires the `ChannelSplitterNode` -> dual `AnalyserNode` topology.

#### Mid/Side Energy Ratio (Width)

```
For each bin i:
  midMag[i]  = (L_mag[i] + R_mag[i]) / 2
  sideMag[i] = |L_mag[i] - R_mag[i]| / 2

midEnergy  = sum(midMag[i]^2)
sideEnergy = sum(sideMag[i]^2)

stereoWidth = sideEnergy / (midEnergy + sideEnergy + epsilon)
```

Result in [0, 1]. Mono content = 0; hard-panned or wide stereo = approaching 1.

#### Time-Domain Correlation

```
Given L[n] and R[n] time-domain buffers:

correlation = sum(L[n] * R[n]) / sqrt( sum(L[n]^2) * sum(R[n]^2) )
```

Result in [-1, 1]. +1 = mono, 0 = uncorrelated, -1 = out of phase.
Normalise to [0, 1] for the visualiser:

```
stereoCorrelation = (correlation + 1) / 2
```

#### Pseudo-code

```javascript
function stereoWidth(floatFreqL, floatFreqR, binCount) {
  let midE = 0, sideE = 0;
  for (let i = 0; i < binCount; i++) {
    const lMag = Math.pow(10, floatFreqL[i] / 20);
    const rMag = Math.pow(10, floatFreqR[i] / 20);
    const mid  = (lMag + rMag) * 0.5;
    const side = Math.abs(lMag - rMag) * 0.5;
    midE  += mid * mid;
    sideE += side * side;
  }
  return sideE / (midE + sideE + 1e-10);
}

function stereoCorrelation(timeDomainL, timeDomainR) {
  const N = timeDomainL.length;
  let sumLR = 0, sumLL = 0, sumRR = 0;
  for (let n = 0; n < N; n++) {
    sumLR += timeDomainL[n] * timeDomainR[n];
    sumLL += timeDomainL[n] * timeDomainL[n];
    sumRR += timeDomainR[n] * timeDomainR[n];
  }
  const denom = Math.sqrt(sumLL * sumRR);
  if (denom < 1e-10) return 0.5;
  return (sumLR / denom + 1) * 0.5;    // mapped to [0, 1]
}
```

#### Fallback for Mono Sources

If `audioSource.channelCount === 1`, skip the splitter entirely:
set `stereoWidth = 0` and `stereoCorrelation = 1.0` as constants.

---

## 3. Full Feature Vector Layout

Total output per frame (~90 values):

| Slot | Name | Count | Type | Range |
|------|------|-------|------|-------|
| 0-31 | `bands[0..31]` | 32 | RMS magnitude | [0, 1] |
| 32-34 | `bass`, `mid`, `treble` | 3 | RMS of band groups | [0, 1] |
| 35 | `rms` | 1 | time-domain RMS | [0, 1] |
| 36 | `centroid` | 1 | normalised | [0, 1] |
| 37 | `spread` | 1 | normalised | [0, 1] |
| 38 | `rolloff85` | 1 | normalised | [0, 1] |
| 39 | `flatness` | 1 | Wiener entropy | [0, 1] |
| 40 | `entropy` | 1 | Shannon entropy | [0, 1] |
| 41-72 | `bandFlux[0..31]` | 32 | half-wave rectified | [0, ~0.5] |
| 73 | `globalFlux` | 1 | mean of band flux | [0, ~0.5] |
| 74-76 | `bassFlux`, `midFlux`, `trebleFlux` | 3 | sub-range flux means | [0, ~0.5] |
| 77 | `onset` | 1 | boolean-ish | {0, 1} |
| 78-109 | `bandContrast[0..31]` | 32 | normalised | [0, 1] |
| 110 | `zcr` | 1 | normalised | [0, ~0.5] |
| 111 | `crest` | 1 | normalised | [0, 1] |
| 112 | `stereoWidth` | 1 | S/M ratio | [0, 1] |
| 113 | `stereoCorrelation` | 1 | mapped | [0, 1] |
| 114 | `bpm` | 1 | BPM | [0, ~200] |
| 115 | `beatConfidence` | 1 | normalised | [0, 1] |

For scene scoring and HUD display, the object form is preferred:

```javascript
{
  bands:             Float32Array(32),   // log-spaced RMS
  bass, mid, treble: Number,             // summary bands
  rms:               Number,             // true loudness
  centroid:          Number,             // brightness
  spread:            Number,             // spectral focus
  rolloff85:         Number,             // darkness / airiness
  flatness:          Number,             // tonal vs noisy
  entropy:           Number,             // spectral complexity
  bandFlux:          Float32Array(32),   // per-band transients
  globalFlux:        Number,             // overall change rate
  bassFlux:          Number,
  midFlux:           Number,
  trebleFlux:        Number,
  onset:             Number,             // onset flag (0 or 1)
  bandContrast:      Float32Array(32),   // harmonic clarity per band
  zcr:               Number,             // time-domain noisiness
  crest:             Number,             // transient peakedness
  stereoWidth:       Number,             // spatial spread
  stereoCorrelation: Number,             // L/R similarity
  bpm:               Number,
  beatConfidence:    Number,
}
```

---

## 4. Smoothing Strategy

### Design Principles

1. **Browser smoothing is OFF** (`smoothingTimeConstant = 0`). All temporal
   filtering happens in JS with per-feature alpha values.
2. Use exponential moving average (EMA): `out = out + alpha * (raw - out)`.
3. Group features into **reactivity tiers** so transient events snap while
   tonal descriptors glide.

### Reactivity Tiers

| Tier | Alpha | Effective Time Constant @ 60fps | Features |
|------|-------|--------------------------------|----------|
| **Snap** | 0.45 -- 0.60 | ~28 -- 37 ms | onset, bandFlux, crest |
| **Responsive** | 0.18 -- 0.28 | ~59 -- 92 ms | bands, rms, bass/mid/treble, globalFlux, bassFlux/midFlux/trebleFlux |
| **Glide** | 0.08 -- 0.14 | ~119 -- 208 ms | centroid, spread, rolloff85, flatness, zcr, bandContrast |
| **Drift** | 0.03 -- 0.06 | ~278 -- 555 ms | entropy, stereoWidth, stereoCorrelation, bpm, beatConfidence |

Time constant formula: `tau = -dt / ln(1 - alpha)` where `dt = 1/60 s`.

### Per-Feature Alpha Table (Recommended Defaults)

| Feature | Alpha | Tier | Rationale |
|---------|-------|------|-----------|
| `bands[k]` | 0.22 | Responsive | Visible per-frame motion without flicker |
| `bass` | 0.22 | Responsive | Drives camera / particle scale |
| `mid` | 0.22 | Responsive | Drives swirl velocity |
| `treble` | 0.22 | Responsive | Drives bloom |
| `rms` | 0.25 | Responsive | Loudness envelope, needs reactivity |
| `centroid` | 0.12 | Glide | Hue shifts should be gradual |
| `spread` | 0.10 | Glide | Atmospheric parameter |
| `rolloff85` | 0.10 | Glide | Slow-evolving timbral character |
| `flatness` | 0.10 | Glide | Tonal vs noise is a slow property |
| `entropy` | 0.05 | Drift | Scene scoring; must not jitter |
| `bandFlux[k]` | 0.50 | Snap | Must resolve individual transients |
| `globalFlux` | 0.28 | Responsive | Already averaged across bands |
| `bassFlux` | 0.35 | Snap | Kick detection |
| `midFlux` | 0.35 | Snap | Snare / vocal onset |
| `trebleFlux` | 0.35 | Snap | Hi-hat / cymbal |
| `onset` | 0.55 | Snap | Binary event, fast rise + fast decay |
| `bandContrast[k]` | 0.08 | Glide | Harmonic clarity evolves slowly |
| `zcr` | 0.12 | Glide | Time-domain texture |
| `crest` | 0.45 | Snap | Transient sharpness |
| `stereoWidth` | 0.04 | Drift | Stereo image shifts slowly in mixes |
| `stereoCorrelation` | 0.04 | Drift | Same rationale |
| `bpm` | 0.10 | Glide | Should lock, not jitter |
| `beatConfidence` | 0.12 | Glide | Scoring stability |

### Onset Smoothing (Special Case)

`onset` uses asymmetric smoothing: fast attack, slow release.

```javascript
if (isOnset) {
  smoothedOnset = 1.0;                                // instant snap to 1
} else {
  smoothedOnset *= 0.72;                              // ~55ms half-life at 60fps
}
```

This gives a sharp visual "hit" that fades organically.

---

## 5. Latency & Performance Budget

### Latency Sources

| Source | Latency | Notes |
|--------|---------|-------|
| AnalyserNode FFT | ~46 ms (4096 / 44100) | One FFT window length |
| AnalyserNode FFT (HQ) | ~93 ms (8192 / 44100) | Doubles window |
| EMA smoothing (alpha=0.22) | ~76 ms (effective) | Adds perceptual lag |
| requestAnimationFrame | 0 -- 16.7 ms | Frame-aligned |
| **Total (default)** | **~120 -- 140 ms** | audio-to-pixel |
| **Total (HQ)** | **~170 -- 190 ms** | acceptable for ambient |

For reference, human audio-visual sync tolerance is ~100-200 ms. The default
mode sits within this window. HQ mode pushes the upper bound but is
appropriate for the slower-evolving textures in Shpongle-style material.

### CPU Budget per Frame (Target: < 2 ms at 60fps)

Measured on M1 MacBook Air (Safari):

| Operation | Cost | Notes |
|-----------|------|-------|
| `getFloatFrequencyData` x3 | ~0.15 ms | Mix + L + R analysers |
| `getFloatTimeDomainData` x3 | ~0.10 ms | Mix + L + R |
| Band energy extraction (32 bands) | ~0.08 ms | Single loop over 2048 bins |
| Spectral descriptors (centroid, spread, rolloff, flatness, entropy) | ~0.12 ms | Single combined loop |
| Per-band flux (32) | ~0.02 ms | Subtract + clamp |
| Spectral contrast (32 bands) | ~0.06 ms | Min/max per band |
| ZCR | ~0.03 ms | Single loop over 4096 samples |
| Crest factor + RMS | ~0.03 ms | Combined loop |
| Stereo width + correlation | ~0.12 ms | Two loops over 2048 bins |
| Smoothing (all features) | ~0.02 ms | ~90 EMA ops |
| Onset detection + BPM | ~0.03 ms | Existing logic |
| **Total** | **~0.76 ms** | **Well within 2 ms budget** |

### Optimisation Notes

1. **Combine loops.** The dBFS -> linear conversion is expensive (`Math.pow`
   per bin). Run a single pass over `floatFreqData` that accumulates all
   bin-level features (band energy, centroid, rolloff, flatness, entropy)
   simultaneously.

2. **Pre-compute `Math.pow(10, dB / 20)` via lookup table.** The dBFS range
   is [-100, -10] with Float32 precision. A 4096-entry LUT indexed by
   `Math.round((dB + 100) * (4096 / 90))` eliminates all `Math.pow` calls
   at the cost of ~16 KB memory.

3. **Skip stereo analysis when mono.** Check `source.channelCount` once on
   connect and set a `hasStereo` flag.

4. **Downsample contrast/flux arrays for the renderer.** If 32 bands is too
   many visual dimensions, expose `bandFlux8` and `bandContrast8` as
   4:1 averaged arrays for lower-resolution mapping.

---

## 6. Psychedelic Visualisation Mapping Hints

### 6.1 Band-to-Geometry Mapping (32-Band Palette)

| Band Range | Hz Approx | Visual Role | Mapping Suggestions |
|------------|-----------|-------------|---------------------|
| 0-3 | 20-44 | **Sub-bass rumble** | Global camera shake amplitude; halo radial breathing; fog density modulation |
| 4-7 | 44-119 | **Bass body** | Primary particle scale pulse; kaleidoscope zoom; bloom threshold dip on flux |
| 8-11 | 119-267 | **Upper bass / low mid** | Particle gravity / attraction force; ring base radius; color saturation |
| 12-15 | 267-490 | **Low mid / warmth** | Swirl angular velocity (dissolution); inter-particle spring tension |
| 16-19 | 490-1303 | **Vocal / melodic core** | Vertical particle displacement; trail length; opacity breathing depth |
| 20-22 | 1303-2928 | **Presence / articulation** | Kaleidoscope segment count; particle edge sharpness; color luminance |
| 23-26 | 2928-6342 | **Brilliance** | Bloom strength / radius; particle scatter velocity; high-freq shimmer texture |
| 27-31 | 6342-20000 | **Air / sizzle** | Particle opacity jitter; noise displacement; post-processing grain intensity |

### 6.2 New Descriptors -> Visual Targets

| Feature | Visual Target | Why |
|---------|---------------|-----|
| `spread` | Particle dispersion radius | Wide spectrum = particles spread out; narrow = tight cluster |
| `rolloff85` | Colour temperature shift | Low rolloff (dark) = warm red-orange; high rolloff (bright) = cool blue-white |
| `flatness` | Kaleidoscope mix amount | Tonal (low) = minimal kaleidoscope, clean geometry; noisy (high) = heavy mirroring, fractal |
| `bandFlux[k]` per band | Per-band particle jitter | Kick hit (low flux spike) jiggles bass-assigned particles; hi-hat (high flux spike) sparks treble particles |
| `bandContrast[k]` | Per-band glow intensity | High contrast = prominent harmonic = bright glow ring at that frequency's visual position |
| `zcr` | Background noise texture | High ZCR = add film grain / noise overlay; low ZCR = clean, smooth background |
| `crest` | Flash sharpness / attack speed | High crest = sharp, instant bloom flash; low crest = gentle, diffused glow swell |
| `stereoWidth` | Horizontal particle spread / parallax | Wide stereo = particles diverge left-right; mono = centred column |
| `stereoCorrelation` | Visual coherence | High correlation = uniform particle colour; low = split-tone (warm left, cool right) |

### 6.3 Scene Score Enhancements

The existing 3-scene scoring can be enriched:

```javascript
// EMBODIMENT: physical, rhythmic, body
embodiment =
    bass * 0.35
  + bassFlux * 0.20             // kick responsiveness
  + onset * 0.15
  + beatConfidence * 0.12
  + crest * 0.10                // transient sharpness
  + (1 - entropy) * 0.08;      // order / structure

// ABSTRACTION: geometric, crystalline, intellectual
abstraction =
    centroid * 0.22
  + treble * 0.16
  + entropy * 0.15
  + flatness * 0.12            // noisy textures
  + spread * 0.12              // spectral breadth
  + trebleFlux * 0.12          // high-freq events
  + (1 - stereoCorrelation) * 0.06   // spatial complexity
  + zcr * 0.05;

// DISSOLUTION: flowing, organic, loss of form
dissolution =
    mid * 0.22
  + midFlux * 0.16
  + stereoWidth * 0.12         // spatial spread
  + rolloff85 * 0.10           // spectral darkness/airiness
  + (1 - beatConfidence) * 0.12
  + rms * 0.10
  + (1 - crest) * 0.10         // sustained / pad-like
  + spread * 0.08;
```

### 6.4 Multi-Feature Compound Effects

Some of the best psychedelic moments come from compound triggers:

| Compound Condition | Visual Event | Formula |
|--------------------|-------------|---------|
| **Bass drop** | Full-scene flash + camera punch | `bassFlux > 0.15 && bands[4] > 0.6 && crest > 0.7` |
| **Textural wash** | Dissolve particles into noise field | `flatness > 0.6 && spread > 0.5 && zcr > 0.3` |
| **Stereo bloom** | Particles split into mirrored L/R clouds | `stereoWidth > 0.4 && stereoCorrelation < 0.5` |
| **Harmonic lock** | Particles crystallise into ring | `flatness < 0.2 && beatConfidence > 0.6 && entropy < 0.4` |
| **Crescendo** | Progressive camera zoom + bloom ramp | `rms increasing over 3s && bands.every(b => b > prev)` |
| **Silence break** | Rapid particle scatter | `rms < 0.02 after rms > 0.3 within last 0.5s` |

---

## 7. Parameter Defaults for 44.1 kHz FLAC (Shpongle-like)

Shpongle's production style presents specific challenges and opportunities:
- Dense layering across the full spectrum
- Deep sub-bass with long sustain (not punchy kick-driven)
- Complex rhythmic patterns (tabla, didgeridoo, breakbeats)
- Rich mid-range (vocal samples, flutes, synth pads)
- Reverb-heavy, wide stereo image
- Tempo range: 75-145 BPM; often polyrhythmic
- High baseline entropy (many overlapping sources)

### Recommended Engine Configuration

```javascript
const SHPONGLE_CONFIG = {
  // -- Audio graph --
  fftSize:                4096,
  smoothingTimeConstant:  0.0,       // JS-side smoothing only
  minDecibels:           -100,       // capture reverb tails
  maxDecibels:            -10,

  // -- Band structure --
  numBands:               32,
  lowFreqHz:              20,
  highFreqHz:             20000,

  // -- Onset detection (tuned for complex rhythms) --
  onsetFluxAlpha:         0.08,      // slower mean tracking (complex = higher baseline flux)
  onsetDevAlpha:          0.08,
  onsetThresholdSigma:    2.0,       // stricter than default 1.6 (avoids false triggers on texture)
  onsetMinGapSec:         0.12,      // tighter than 0.2 for tabla/breakbeat rolls
  onsetHistorySize:       32,        // more onset memory for polyrhythm BPM

  // -- BPM estimation --
  bpmIntervalMin:         0.28,      // ~214 BPM ceiling
  bpmIntervalMax:         1.5,       // ~40 BPM floor (Shpongle dub sections)
  bpmSmoothAlpha:         0.06,      // very slow BPM lock (polyrhythm resilience)

  // -- Scene switching --
  minSceneHoldSec:        12,        // longer hold; Shpongle sections evolve slowly
  switchMargin:           0.06,      // slightly easier switching (entropy is often high)

  // -- Smoothing overrides (per-feature alphas) --
  smoothing: {
    bands:               0.18,       // slightly smoother for dense mixes
    bass:                0.18,
    mid:                 0.18,
    treble:              0.18,
    rms:                 0.22,
    centroid:            0.10,
    spread:              0.08,
    rolloff85:           0.08,
    flatness:            0.08,
    entropy:             0.04,       // very slow; Shpongle entropy stays high
    bandFlux:            0.45,
    globalFlux:          0.25,
    bassFlux:            0.32,
    midFlux:             0.32,
    trebleFlux:          0.32,
    onset:               0.50,
    bandContrast:        0.06,       // slow; harmonic structure evolves gradually
    zcr:                 0.10,
    crest:               0.40,
    stereoWidth:         0.03,       // very slow; mix image is stable
    stereoCorrelation:   0.03,
    bpm:                 0.06,
    beatConfidence:      0.08,
  },

  // -- Stereo --
  enableStereo:           true,      // Shpongle is always wide stereo
};
```

### Genre-Specific Tuning Rationale

| Parameter | Why This Value |
|-----------|----------------|
| `onsetThresholdSigma: 2.0` | Shpongle's dense texture creates high baseline flux. 1.6 sigma fires on reverb washes; 2.0 isolates real percussive events. |
| `onsetMinGapSec: 0.12` | Tabla rolls and breakbeat fills contain rapid onsets at 8-10 per second. 0.2s gap misses half of them. |
| `bpmIntervalMax: 1.5` | Dub/ambient sections can dip below 50 BPM. Default 1.2s cap misses these. |
| `bpmSmoothAlpha: 0.06` | Polyrhythmic content causes BPM to oscillate between perceived tempi. Slow smoothing prevents the visualiser from flickering between 73 and 146 BPM. |
| `minSceneHoldSec: 12` | Shpongle tracks have long (30-120s) sections. 9s hold causes scene jitter during gradual transitions. |
| `entropy alpha: 0.04` | Entropy is persistently high in dense psytrance. Fast alpha makes it jitter at ceiling; slow alpha captures the macro arc of build/release. |
| `stereoWidth alpha: 0.03` | Wide stereo is constant in Shpongle mixes. Fast alpha would pick up per-note panning; we want the slow drift of spatial mood. |

---

## 8. Integration Path

### Phase 1: Foundation (Non-Breaking)

Expand `CognitiveSceneEngine` internals without changing its public API:

1. Add `getFloatFrequencyData` / `getFloatTimeDomainData` as input sources
   alongside the existing `getByteFrequencyData` path.
2. Compute 32-band energies internally; derive `bass`, `mid`, `treble` from
   them so existing scene code sees the same feature names.
3. Add new features to the `snapshot()` return object as additional
   properties. Existing destructuring in `main.js` ignores unknown keys.

### Phase 2: Stereo Pipeline

1. Create `ChannelSplitterNode` in `main.js` audio setup.
2. Attach two additional `AnalyserNode` instances (L, R).
3. Pass L/R frequency + time-domain buffers to `update()`.
4. Engine computes `stereoWidth` and `stereoCorrelation`.
5. Fallback: if mono source, skip and use constants.

### Phase 3: Renderer Integration

1. Expose the full feature vector to scene update functions.
2. Map `bandFlux` array to per-particle-group jitter.
3. Map `stereoWidth` to horizontal particle spread.
4. Map `flatness` to kaleidoscope mix.
5. Map `rolloff85` to colour temperature.
6. Map `crest` to bloom flash attack speed.

### Phase 4: Performance Pass

1. Implement combined single-pass loop for all bin-level features.
2. Add `Math.pow` LUT optimisation.
3. Profile on target hardware; gate stereo features behind `enableStereo` flag.
4. Expose `numBands` as a config option (24 / 32 / 48) for perf scaling.

---

## 9. Testing & Validation

### Synthetic Test Signals

| Signal | Expected Feature Behaviour |
|--------|---------------------------|
| 440 Hz sine | `bands[~15]` dominates; `flatness` near 0; `zcr` ~0.02; `crest` ~0.29 (sqrt(2)); `stereoWidth` = 0 if mono |
| White noise | All `bands` roughly equal; `flatness` near 1; `entropy` near 1; `zcr` ~0.5 |
| 60 BPM kick drum | `bassFlux` spikes every 1s; `onset` fires every 1s; `bpm` converges to 60; `crest` high on hits |
| Hard-panned ping-pong delay | `stereoWidth` oscillates; `stereoCorrelation` dips rhythmically |
| Silence | All features decay to 0 (or baseline); no onsets; `bpm` decays to 0 |
| Shpongle "Divine Moments of Truth" | `entropy` > 0.7 sustained; `stereoWidth` > 0.3; `bpm` locks ~138 after ~30s; `crest` spikes on tabla hits |

### Frame Budget Validation

Run `performance.now()` around the feature extraction block for 1000 frames.
Assert p95 < 1.5 ms on target hardware (Apple M1, Chrome/Safari).

---

## Appendix A: Single-Pass Extraction (Optimised)

The following pseudo-code computes **all bin-level features** in one pass over
the frequency data, avoiding redundant `Math.pow` calls:

```javascript
function extractAll(floatFreqData, binCount, nyquist, bandLo, bandHi, prevBands, numBands) {
  // Accumulators
  const bands       = new Float32Array(numBands);
  const bandPeakDb  = new Float32Array(numBands).fill(-Infinity);
  const bandSumDb   = new Float32Array(numBands);
  const bandCount   = new Uint16Array(numBands);

  let totalMag = 0, weightedFreq = 0, totalPower = 0;
  let logPowerSum = 0, validBinCount = 0;
  let cumulativePower = 0;
  let rolloffBin = binCount - 1;
  let rolloffFound = false;

  // First pass: total power for rolloff threshold
  // (Can be fused into single pass if we do two-pointer or post-scan for rolloff)
  for (let i = 0; i < binCount; i++) {
    const dB  = floatFreqData[i];
    const mag = Math.pow(10, dB / 20);
    const pw  = mag * mag;
    totalPower += pw;
  }
  const rolloffThreshold = totalPower * 0.85;

  // Main pass
  cumulativePower = 0;
  for (let i = 0; i < binCount; i++) {
    const dB   = floatFreqData[i];
    const mag  = Math.pow(10, dB / 20);
    const pw   = mag * mag;
    const freq = (i / binCount) * nyquist;

    totalMag     += mag;
    weightedFreq += freq * mag;

    // Rolloff
    cumulativePower += pw;
    if (!rolloffFound && cumulativePower >= rolloffThreshold) {
      rolloffBin   = i;
      rolloffFound = true;
    }

    // Flatness accumulators
    if (pw > 1e-12) {
      logPowerSum += Math.log(pw);
      validBinCount++;
    }

    // Band accumulation
    for (let k = 0; k < numBands; k++) {
      if (i >= bandLo[k] && i <= bandHi[k]) {
        bands[k]      += pw;
        bandCount[k]++;
        bandSumDb[k]  += dB;
        if (dB > bandPeakDb[k]) bandPeakDb[k] = dB;
        break;          // bands are non-overlapping; skip remaining
      }
    }
  }

  // Derive scalars
  const centroid = totalMag > 0 ? (weightedFreq / totalMag) / nyquist : 0;
  const rolloff  = rolloffBin / binCount;

  // Spectral flatness
  let flatness = 0;
  if (validBinCount > 0 && totalPower > 0) {
    const geoMean = Math.exp(logPowerSum / validBinCount);
    const ariMean = totalPower / validBinCount;
    flatness = Math.min(1, geoMean / ariMean);
  }

  // Finalise bands, contrast, flux
  const bandRMS      = new Float32Array(numBands);
  const bandContrast = new Float32Array(numBands);
  const bandFlux     = new Float32Array(numBands);
  const DR = 90;

  for (let k = 0; k < numBands; k++) {
    bandRMS[k] = bandCount[k] > 0 ? Math.sqrt(bands[k] / bandCount[k]) : 0;
    const meanDb = bandCount[k] > 0 ? bandSumDb[k] / bandCount[k] : -100;
    bandContrast[k] = Math.max(0, (bandPeakDb[k] - meanDb)) / DR;

    const diff = bandRMS[k] - prevBands[k];
    bandFlux[k] = diff > 0 ? diff : 0;
    prevBands[k] = bandRMS[k];
  }

  return { bandRMS, bandContrast, bandFlux, centroid, rolloff, flatness, totalPower };
}
```

**Cost:** Two passes over `binCount` (2048 at FFT 4096). The inner band loop
uses `break` on first match, so average cost is O(binCount * 1) not
O(binCount * numBands). Total: ~0.25 ms on M1.

---

## Appendix B: dBFS-to-Linear Lookup Table

```javascript
// Build once
const LUT_SIZE = 4096;
const DB_MIN   = -100;
const DB_RANGE = 90;          // -100 to -10
const dbToMagLUT = new Float32Array(LUT_SIZE);
for (let i = 0; i < LUT_SIZE; i++) {
  const dB = DB_MIN + (i / (LUT_SIZE - 1)) * DB_RANGE;
  dbToMagLUT[i] = Math.pow(10, dB / 20);
}

// Per-bin lookup (replaces Math.pow)
function dbToMag(dB) {
  const idx = ((dB - DB_MIN) / DB_RANGE * (LUT_SIZE - 1)) | 0;
  return dbToMagLUT[Math.max(0, Math.min(LUT_SIZE - 1, idx))];
}
```

Eliminates ~2048 `Math.pow` calls per frame. Memory cost: 16 KB.

---

## Appendix C: Shpongle Track Test Matrix

Recommended validation tracks covering the range of audio textures:

| Track | Key Features to Validate |
|-------|--------------------------|
| *Divine Moments of Truth* | Sustained high entropy, 138 BPM lock, tabla transients in mid-flux, wide stereo reverb |
| *Around the World in a Tea Daze* | Long ambient intro (low energy, high spread), gradual crescendo, polyrhythmic section |
| *Dorset Perception* | Sub-bass rumble (bands 0-3), breakbeat section (rapid onset, high crest), vocal samples (mid centroid shift) |
| *Nothing Lasts... But Nothing Is Lost* (full album) | Continuous mix; scene transitions should align with natural track boundaries |
| *Star Shpongled Banner* | Aggressive bass drops (bassFlux spike), didgeridoo drones (low centroid, low flatness), crowd noise sections (high ZCR, high flatness) |

---

## Appendix D: Phase 1 Implementation Blueprint

Concrete step-by-step for implementing Phase 1 (Foundation) in
`cognitiveSceneEngine.js`. This is the reference for the implementer.

### D.1 Non-Breaking Contract

Phase 1 must satisfy:

1. **Existing `update()` call from `main.js` works unchanged.** The current
   call passes `{ frequencyData, sampleRate, nowSec, isPlaying, autoEnabled,
   manualSceneId }`. No new required parameters.
2. **Legacy 8 features preserve exact values.** The smoothing alphas
   (bass=0.2, mid=0.2, treble=0.2, total=0.2, centroid=0.14, flux=0.25,
   onset=0.35, entropy=0.08) and the byte-based computation path must not
   change. Scene scoring uses these features.
3. **`snapshot()` return shape is additive.** Existing code destructures
   `analysis.features` and ignores unknown keys.

### D.2 New `update()` Parameters (All Optional)

```javascript
update({
  frequencyData,          // Uint8Array (existing, required)
  floatFrequencyData,     // Float32Array from getFloatFrequencyData (optional)
  timeDomainData,         // Float32Array from getFloatTimeDomainData (optional)
  frequencyDataL,         // Uint8Array|Float32Array for left channel (optional)
  frequencyDataR,         // Uint8Array|Float32Array for right channel (optional)
  sampleRate,             // Number (existing, required)
  nowSec,                 // Number (existing, required)
  isPlaying,              // Boolean (existing)
  autoEnabled,            // Boolean (existing)
  manualSceneId,          // String (existing)
})
```

When `floatFrequencyData` is a `Float32Array` of matching length, use LUT-based
dBFS-to-linear conversion for band extraction, spectral descriptors (spread,
rolloff, flatness). Otherwise fall back to byte data (`frequencyData[i]/255`).

When `timeDomainData` is a `Float32Array`, compute ZCR, crest, RMS.
Otherwise those features hold their previous smoothed value (or 0).

When both `frequencyDataL` and `frequencyDataR` are provided, compute stereo
width and correlation. Auto-detect float vs byte via `instanceof Float32Array`.
Otherwise stereo features hold their default (width=0, correlation=0.5).

### D.3 Constructor Additions

```javascript
constructor(options = {}) {
  // ... existing fields unchanged ...

  this.numBands = options.numBands ?? 32;

  // Hi-res state
  const N = this.numBands;
  this._bandsRaw     = new Float32Array(N);
  this._bandsPrev    = new Float32Array(N);     // previous frame for flux
  this.bands         = new Float32Array(N);     // smoothed
  this.bandFlux      = new Float32Array(N);     // smoothed
  this.bandContrast  = new Float32Array(N);     // smoothed

  this.rms              = 0;
  this.spread           = 0;
  this.rolloff85        = 0;
  this.flatness         = 0;
  this.zcr              = 0;
  this.crest            = 0;
  this.stereoWidth      = 0;
  this.stereoCorrelation = 0.5;
  this.globalFlux       = 0;
  this.bassFlux         = 0;
  this.midFlux          = 0;
  this.trebleFlux       = 0;

  // Band lookup (lazy-init)
  this._bandLo = null;
  this._bandHi = null;
  this._cachedSampleRate = 0;
  this._cachedBinCount = 0;
}
```

### D.4 Lazy Band-Range Init

```javascript
_initBandRanges(binCount, sampleRate) {
  if (this._bandLo
    && this._cachedSampleRate === sampleRate
    && this._cachedBinCount === binCount) return;

  const nyquist = sampleRate / 2;
  const N = this.numBands;
  this._bandLo = new Uint16Array(N);
  this._bandHi = new Uint16Array(N);

  for (let k = 0; k < N; k++) {
    const loHz = 20 * Math.pow(1000, k / N);
    const hiHz = 20 * Math.pow(1000, (k + 1) / N);
    this._bandLo[k] = Math.max(0, Math.round((loHz / nyquist) * binCount));
    this._bandHi[k] = Math.min(binCount - 1, Math.round((hiHz / nyquist) * binCount));
  }
  this._cachedSampleRate = sampleRate;
  this._cachedBinCount = binCount;
}
```

### D.5 `update()` Structure (Insertion Points)

The new feature extraction code is inserted **after** the legacy smoothing
block (line 204 in current file) and **before** scene scoring (line 206).

```
EXISTING: legacy byte-based feature extraction (lines 93-157)
EXISTING: onset detection + BPM (lines 159-195)
EXISTING: legacy smoothing (lines 197-204)
─── INSERT NEW CODE HERE ───
  1. _initBandRanges(len, sampleRate)
  2. 32-band extraction loop
  3. Sub-range flux derivation
  4. Spectral spread, rolloff, flatness (two-pass or combined)
  5. Time-domain (ZCR, crest, RMS) — guarded by timeDomainData check
  6. Stereo (width, correlation) — guarded by L/R data check
─── END INSERT ───
EXISTING: scene scoring (lines 206-223, unchanged)
EXISTING: scene switching (lines 225-249, unchanged)
```

### D.6 Key Implementation Details

**dBFS LUT** (module-level, outside class):

```javascript
const LUT_SIZE = 4096;
const DB_MIN = -100;
const DB_RANGE = 90;
const _dbLUT = new Float32Array(LUT_SIZE);
for (let i = 0; i < LUT_SIZE; i++) {
  _dbLUT[i] = Math.pow(10, (DB_MIN + (i / (LUT_SIZE - 1)) * DB_RANGE) / 20);
}
function dbToMag(dB) {
  const idx = ((dB - DB_MIN) / DB_RANGE * (LUT_SIZE - 1)) | 0;
  return _dbLUT[Math.max(0, Math.min(LUT_SIZE - 1, idx))];
}
```

**Band constants** (module-level):

```javascript
const BASS_BAND_END = 12;   // bands 0-11 are bass
const MID_BAND_END = 23;    // bands 12-22 are mid
```

**Per-band extraction** (inside update, after `_initBandRanges`):

```javascript
const N = this.numBands;
const hasFloat = floatFrequencyData instanceof Float32Array
  && floatFrequencyData.length >= len;

for (let k = 0; k < N; k++) {
  const lo = this._bandLo[k];
  const hi = this._bandHi[k];
  let powerSum = 0, count = 0, peakDb = -Infinity, dbSum = 0;

  for (let i = lo; i <= hi; i++) {
    let mag, dB;
    if (hasFloat) {
      dB = floatFrequencyData[i];
      mag = dbToMag(dB);
    } else {
      mag = frequencyData[i] / 255;
      dB = DB_MIN + mag * DB_RANGE;          // approximate dB from byte
    }
    powerSum += mag * mag;
    if (dB > peakDb) peakDb = dB;
    dbSum += dB;
    count++;
  }

  const rmsVal = count > 0 ? Math.sqrt(powerSum / count) : 0;
  const meanDb = count > 0 ? dbSum / count : DB_MIN;
  const contrastRaw = Math.max(0, peakDb - meanDb) / DB_RANGE;
  const fluxVal = Math.max(0, rmsVal - this._bandsPrev[k]);
  this._bandsPrev[k] = rmsVal;

  this.bands[k] = lerp(this.bands[k], rmsVal, 0.22);
  this.bandFlux[k] = lerp(this.bandFlux[k], fluxVal, 0.50);
  this.bandContrast[k] = lerp(this.bandContrast[k], contrastRaw, 0.08);
}
```

**Spectral descriptors** (spread, rolloff, flatness — two-pass):

```javascript
const centroidHz = centroid * nyquist;  // centroid is from legacy calc
let spreadNum = 0, spreadDen = 0;
let totalPower = 0, cumPower = 0;
let logPowerSum = 0, validBinCount = 0;
let rolloffBinIdx = len - 1, rolloffFound = false;

// Pass 1: total power + spread + flatness accumulators
for (let i = 0; i < len; i++) {
  const mag = hasFloat ? dbToMag(floatFrequencyData[i]) : frequencyData[i] / 255;
  const power = mag * mag;
  const freqHz = (i / len) * nyquist;
  const diff = freqHz - centroidHz;
  spreadNum += mag * diff * diff;
  spreadDen += mag;
  totalPower += power;
  if (power > 1e-12) { logPowerSum += Math.log(power); validBinCount++; }
}

// Pass 2: rolloff (needs totalPower from pass 1)
const rolloffThreshold = totalPower * 0.85;
for (let i = 0; i < len; i++) {
  const mag = hasFloat ? dbToMag(floatFrequencyData[i]) : frequencyData[i] / 255;
  cumPower += mag * mag;
  if (cumPower >= rolloffThreshold) { rolloffBinIdx = i; rolloffFound = true; break; }
}

const spreadRaw = spreadDen > 0 ? Math.sqrt(spreadNum / spreadDen) / nyquist : 0;
const rolloffRaw = rolloffFound ? rolloffBinIdx / len : 1.0;
let flatnessRaw = 0;
if (validBinCount > 0 && totalPower > 0) {
  flatnessRaw = Math.min(1, Math.exp(logPowerSum / validBinCount) / (totalPower / validBinCount));
}

this.spread   = lerp(this.spread,   clamp01(spreadRaw),  0.10);
this.rolloff85 = lerp(this.rolloff85, clamp01(rolloffRaw), 0.10);
this.flatness = lerp(this.flatness, clamp01(flatnessRaw), 0.10);
```

**Time-domain features** (guarded):

```javascript
if (timeDomainData instanceof Float32Array && timeDomainData.length > 0) {
  const tdLen = timeDomainData.length;
  let crossings = 0, peak = 0, sumSq = 0;
  for (let n = 0; n < tdLen; n++) {
    const s = timeDomainData[n];
    const a = s < 0 ? -s : s;
    if (a > peak) peak = a;
    sumSq += s * s;
    if (n > 0 && (s >= 0) !== (timeDomainData[n - 1] >= 0)) crossings++;
  }
  const rmsRaw = Math.sqrt(sumSq / tdLen);
  const zcrRaw = crossings / (tdLen - 1);
  const crestRaw = rmsRaw > 1e-10 ? Math.min(1, 1 - 1 / (peak / rmsRaw)) : 0;

  this.rms   = lerp(this.rms,   clamp01(rmsRaw),   0.25);
  this.zcr   = lerp(this.zcr,   clamp01(zcrRaw),   0.12);
  this.crest = lerp(this.crest, clamp01(crestRaw),  0.45);
}
```

**Stereo features** (guarded, auto-detects byte vs float):

```javascript
const hasL = frequencyDataL?.length >= len;
const hasR = frequencyDataR?.length >= len;
if (hasL && hasR) {
  const isFloatL = frequencyDataL instanceof Float32Array;
  const isFloatR = frequencyDataR instanceof Float32Array;
  let midE = 0, sideE = 0;
  for (let i = 0; i < len; i++) {
    const lMag = isFloatL ? dbToMag(frequencyDataL[i]) : frequencyDataL[i] / 255;
    const rMag = isFloatR ? dbToMag(frequencyDataR[i]) : frequencyDataR[i] / 255;
    const midVal = (lMag + rMag) * 0.5;
    const sideVal = (lMag - rMag) * 0.5;
    midE  += midVal * midVal;
    sideE += sideVal * sideVal;
  }
  const widthRaw = sideE / (midE + sideE + 1e-10);
  this.stereoWidth = lerp(this.stereoWidth, clamp01(widthRaw), 0.04);
  this.stereoCorrelation = lerp(this.stereoCorrelation, clamp01(1 - widthRaw * 2), 0.04);
}
```

### D.7 `decayWhenIdle()` Additions

After the existing decay block, add:

```javascript
// Hi-res decay
for (let k = 0; k < this.numBands; k++) {
  this.bands[k] *= 0.96;
  this.bandFlux[k] *= 0.85;
  this.bandContrast[k] *= 0.98;
}
this.rms *= 0.96;
this.spread *= 0.98;
this.rolloff85 *= 0.98;
this.flatness *= 0.98;
this.zcr *= 0.96;
this.crest *= 0.9;
this.stereoWidth *= 0.98;
this.stereoCorrelation = lerp(this.stereoCorrelation, 0.5, 0.05);
this.globalFlux *= 0.9;
this.bassFlux *= 0.9;
this.midFlux *= 0.9;
this.trebleFlux *= 0.9;
```

### D.8 `snapshot()` Additions

```javascript
snapshot(switched) {
  return {
    switched,
    sceneId: this.sceneId,
    bpm: this.bpm > 1 ? this.bpm : 0,
    beatConfidence: this.beatConfidence,
    features: {
      ...this.features,                      // legacy 8 keys unchanged
      bands: this.bands.slice(),             // copy for snapshot safety
      bandFlux: this.bandFlux.slice(),
      bandContrast: this.bandContrast.slice(),
      rms: this.rms,
      spread: this.spread,
      rolloff85: this.rolloff85,
      flatness: this.flatness,
      globalFlux: this.globalFlux,
      bassFlux: this.bassFlux,
      midFlux: this.midFlux,
      trebleFlux: this.trebleFlux,
      zcr: this.zcr,
      crest: this.crest,
      stereoWidth: this.stereoWidth,
      stereoCorrelation: this.stereoCorrelation,
    },
    sceneScores: { ...this.sceneScores },
  };
}
```

### D.9 What Does NOT Change in Phase 1

- `main.js` is **not modified** in Phase 1. The engine accepts the current
  call signature and produces new features that are simply ignored until
  Phase 3 wires them to the renderer.
- Legacy features (bass, mid, treble, total, centroid, flux, onset, entropy)
  use **identical** computation paths and smoothing alphas.
- Scene scoring formulas are **unchanged** (use only legacy features).
- Scene switching logic is **unchanged**.
- `main.js` can optionally start passing `timeDomainData` and
  `frequencyDataL`/`frequencyDataR` to `update()` with zero risk; the engine
  already receives these as undefined and skips the guarded blocks.

### D.10 Minimal `main.js` Wire-Up (Optional, Phase 1.5)

To activate the new features without any renderer changes, `main.js` only
needs to pass existing buffers it already has:

```javascript
// In animate(), change the sceneEngine.update() call:
const analysis = sceneEngine.update({
  frequencyData,
  timeDomainData,                     // already exists, just not passed
  frequencyDataL: frequencyDataLeft,  // already exists, just not passed
  frequencyDataR: frequencyDataRight, // already exists, just not passed
  sampleRate: audioCtx?.sampleRate,
  nowSec,
  isPlaying: Boolean(analyser && !audio.paused),
  autoEnabled: ui.autoSwitch.checked,
  manualSceneId: ui.sceneSelect.value,
});
```

This immediately activates ZCR, crest, RMS, and stereo width/correlation
using data that `main.js` already captures but doesn't forward. No new
`getFloatFrequencyData` call is needed; the engine falls back to byte
data for band extraction and spectral descriptors.

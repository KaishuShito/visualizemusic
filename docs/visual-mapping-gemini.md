# Music Visualization: Psychedelic Fidelity Mapping Guide

This document defines the high-fidelity mapping of micro-audio features to visual parameters for the `visualizemusic` project. It focuses on achieving a balance between intricate detail and visual readability.

## 1. Feature-to-Visual Matrix

| Audio Feature | Visual Parameter | Behavior Description |
| :--- | :--- | :--- |
| **Bass (20-250Hz)** | Particle Scale | Low-end energy drives the physical volume of primary particles. |
| **Bass (20-250Hz)** | Camera Z-Offset | "Punch" effect: sudden bass increases push/pull the camera. |
| **Mid (250-2.2kHz)** | Ring Base Radius | The melodic core expands the central spectrum ring. |
| **Mid (250-2.2kHz)** | Swirl Velocity | Drives the rotational speed of the "Dissolution" scene elements. |
| **Treble (>2.2kHz)** | Bloom Strength | High-frequency "shimmer" increases the glow intensity. |
| **Treble (>2.2kHz)** | Particle Sharpness | Treble spikes reduce the `alphaTest` threshold for crisper points. |
| **Centroid (Brightness)** | Global Hue Shift | Brighter sounds shift the spectrum toward cool colors (blue/violet). |
| **Centroid (Brightness)** | Fog Color Luminance | High centroid lifts the floor of the background color brightness. |
| **Flux (Spectral Δ)** | Kaleidoscope Rotation | Rapid changes in spectrum drive the "spin" of the mirror effect. |
| **Flux (Spectral Δ)** | Particle Trajectory Deviation | High flux adds chaotic offset to particle pathing. |
| **Onset (Attack)** | Particle Jitter (Flash) | Instantaneous energy bursts trigger a 1-frame position displacement. |
| **Onset (Attack)** | Bloom Threshold Dip | Lowers threshold temporarily to allow more of the scene to glow. |
| **Entropy (Noise)** | Kaleidoscope Sides | Higher complexity/noise increases the number of mirror segments. |
| **Entropy (Noise)** | Particle Opacity Variance | Gritty/noisy signals increase the "static" or "grain" of the points. |
| **Total Energy** | Fog Density | Louder sections increase "atmospheric" thickness (FogExp2). |
| **Total Energy** | Particle Size Attenuation | Volume controls how much particles shrink with distance. |
| **BPM** | Breathing Frequency | Sine-wave "breathing" of the halo aligns with the track tempo. |
| **Beat Confidence** | Smoothing (Lerp) Alpha | Low confidence increases smoothing to avoid visual jitter on complex tracks. |
| **Spectral Flatness** | Ring Line Thickness | Tonal sounds (low flatness) result in thinner, more precise lines. |
| **Sub-Bass (<60Hz)** | Halo Radial Expansion | Ultra-low frequencies expand the outer-most point cloud boundary. |

---

## 2. Scene-Specific Mapping Logic

### **Embodiment (Physicality & Rhythm)**
*   **Focus:** Structural stability and rhythmic "bounce."
*   **Mapping:** 
    *   **Bass -> Position:** Heavy 1:1 coupling between bass amplitude and particle Y-offset.
    *   **Onset -> Bloom:** Sharp, synchronized flashes on every beat.
    *   **Kaleidoscope:** Low mix (0.0 - 0.1). Primary focus is on the 3D geometry, not the 2D overlay.

### **Abstraction (Geometry & Complexity)**
*   **Focus:** Mathematical patterns and high-frequency intricate details.
*   **Mapping:**
    *   **Treble -> Layering:** High frequencies control the vertical separation of particle layers.
    *   **Centroid -> Kaleidoscope Sides:** The "brightness" of the sound dictates the symmetry count (e.g., 6 to 12 sides).
    *   **Entropy -> Displacement:** Noise drives the "glitch" or geometric warping of the layers.

### **Dissolution (Flow & Decay)**
*   **Focus:** Fluidity, radial expansion, and loss of structure.
*   **Mapping:**
    *   **Flux -> Swirl:** Rate of spectral change determines the angular velocity of the spiral.
    *   **Mid-range -> Radial Flow:** Melodic density pushes particles outward from the center.
    *   **Total Energy -> Alpha:** Higher volume makes the "mist" of particles more opaque and immersive.

---

## 3. Anti-Clutter and Readability Rules

To maintain "Psychedelic Fidelity" without devolving into visual chaos:

1.  **Luminance Clamping:** Never allow `Bloom Strength > 1.5` or `Exposure > 1.2`. This prevents "whiteout" where detail is lost in the glow.
2.  **Temporal Easing:** Use different `lerp` factors for different features:
    *   **Fast (0.15 - 0.3):** For Onsets and Bass (reactive).
    *   **Slow (0.01 - 0.05):** For Hue shifts and Fog changes (atmospheric).
3.  **Alpha Sorting/Depth:** Always use `depthWrite: false` and `blending: THREE.AdditiveBlending` for particles. This allows thousands of points to overlap without creates hard edges or "box" artifacts.
4.  **Negative Space:** Ensure the `Fog` color matches the `ClearColor` of the renderer. This creates a natural falloff that prevents the horizon from looking cluttered.

---

## 4. Constraint Fallbacks (CPU/GPU)

When the system is under load (detected via low FPS or high latency):

1.  **Tier 1 (Mild):** Reduce `renderer.setPixelRatio` to `Math.min(window.devicePixelRatio, 1.25)`.
2.  **Tier 2 (Moderate):** Disable `UnrealBloomPass` and switch to a simple `THREE.PointsMaterial` without `map` (use standard squares).
3.  **Tier 3 (Heavy):** Reduce particle count by 50% (`particleCount = 8000`) and disable the Kaleidoscope shader.
4.  **Tier 4 (Critical):** Lower `analyser.fftSize` to `1024` or `512` to reduce audio processing overhead.

---

## 5. Concrete Parameter Ranges

Recommended ranges for a "Strong Detail / No Whiteout" aesthetic:

| Component | Parameter | Min (Chill) | Max (Peak) | Note |
| :--- | :--- | :--- | :--- | :--- |
| **Bloom** | Strength | 0.15 | 1.10 | Avoid > 1.2 to preserve particle edges. |
| **Bloom** | Radius | 0.10 | 0.50 | Keep low for "sharp" glow, high for "misty" glow. |
| **Bloom** | Threshold | 0.65 | 0.90 | Higher means only the brightest peaks glow. |
| **Particles** | Size | 0.12 | 0.45 | Scaled by `devicePixelRatio`. |
| **Particles** | Opacity | 0.30 | 0.85 | Use higher opacity in "Dissolution" scene. |
| **Ring** | Radius | 2.80 | 5.50 | Should never clip the camera frustum. |
| **Ring** | Opacity | 0.05 | 0.35 | Subtle secondary element. |
| **Kaleidoscope** | Mix | 0.00 | 0.75 | Never go 1.0; always keep some 3D perspective. |

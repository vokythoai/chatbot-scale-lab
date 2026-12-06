# Visualizer Design System (`style.md`)

Strict visual and engineering specification for the **Obsidian Liquid Glass** architecture visualizer. Every 2D HUD surface and 3D WebGL material must conform to these measurable tokens so components never drift into generic neon pills, boxy buildings, or washed-out highlights.

---

## 1. Visual Direction (Reference Analysis)

Derived from the dark obsidian liquid-glass capsule reference:
- **Mood:** Precision hardware / optical instrument (inspired by Apple VisionOS smoked glass, Linear, and Vercel dark surfaces).
- **Canvas:** Pure black `#000000` with a restrained dot-matrix ground (`#1a1e26` circular dots at `10%–14%` visual contrast).
- **3D Component Silhouette:** Low-profile rounded-stadium and circular optical lenses (`height: 0.36–0.44` world units), never tall architectural cubes.
- **Glass Optics:** Translucent dark smoked interior (`alpha: 0.16–0.28`) revealing background dots and internal telemetry chips, bounded by a **bevel-only** thin specular glass rim carrying muted warm-copper (`#d98a54`) and cool-steel (`#7da8d6`) chromatic dispersion.

---

## 2. Color Tokens

### Surfaces & Borders
| Token | Value | Usage |
|---|---|---|
| `--bg-canvas` | `#05070b` | WebGL clear color & page ground |
| `--bg-dot` | `#242b38` | Tiled (`WRAP_ADDRESSMODE`) dot-matrix grid points visible through glass |
| `--surface-panel` | `rgba(12, 14, 19, 0.78)` | Primary HUD cards & bars (`backdrop-filter: blur(20px)`) |
| `--surface-elevated` | `rgba(22, 26, 35, 0.84)` | Interactive buttons, active tabs |
| `--surface-inset` | `rgba(0, 0, 0, 0.45)` | Code/manifest paths, segmented tracks |
| `--border-hairline` | `rgba(255, 255, 255, 0.09)` | Default `1px` container border |
| `--border-hover` | `rgba(255, 255, 255, 0.20)` | Hovered interactive control border |
| `--border-active` | `rgba(255, 255, 255, 0.34)` | Selected stage / focused control border |
| `--inner-specular` | `inset 0 1px 0 rgba(255, 255, 255, 0.08)` | Subtle top glass lip on panels |

### Typography Colors
| Token | Value | Usage |
|---|---|---|
| `--ink-primary` | `#f3f5f8` | Headings, active labels, metric figures |
| `--ink-secondary` | `#9ca3af` | Body explanations, descriptions |
| `--ink-muted` | `#636b78` | Section kickers, metadata, inactive controls |

### Semantic & Chromatic Accents (Restrained — Never Neon)
| Token | Value | Usage |
|---|---|---|
| `--accent-warm` | `#d98a54` | Liquid-glass warm rim dispersion, primary CTA |
| `--accent-cool` | `#7da8d6` | Liquid-glass cool rim dispersion, secondary flow |
| `--status-ok` | `#34d399` | Healthy status dot & positive latency figure |
| `--status-warn` | `#e5a93c` | Queue pressure / HPA blind-spot indicator |
| `--status-danger` | `#e05d5d` | Timeout / overflow indicator |

> **Hard Ban:** No violet/purple/magenta anywhere in UI or 3D materials. No multi-stop neon gradient fills on tags or pills.

---

## 3. Typography & Scale

- **UI Sans:** `'Inter', -apple-system, BlinkMacSystemFont, sans-serif`
- **Telemetry Mono:** `'JetBrains Mono', ui-monospace, SFMono-Regular, monospace` (`font-variant-numeric: tabular-nums`)

| Role | Font | Size | Weight | Line Height | Tracking |
|---|---|---:|---:|---:|---|
| Brand Title | Sans | `13px` | `600` | `1.2` | `-0.015em` |
| Panel Heading | Sans | `14px` | `600` | `1.3` | `-0.015em` |
| Section Kicker | Mono | `10px` | `500` | `1.2` | `+0.08em` (uppercase) |
| Body Copy | Sans | `12px` | `400` | `1.5` | `0` |
| Control / Button | Sans | `11.5px` | `500` | `1.0` | `-0.005em` |
| Metric Value | Mono | `15px` | `600` | `1.15` | `-0.02em` |
| Metric Label | Mono | `9.5px` | `500` | `1.2` | `+0.07em` (uppercase) |

---

## 4. Spacing, Layout & Radius Rules

- **Base Grid:** `4px` (`gap: 4px | 8px | 12px | 16px`).
- **Outer Viewport Margin:** `12px` top/left/right, `14px` bottom.
- **Top Bar:** Single horizontal row (`height: 44px`, `padding: 6px 10px`, `border-radius: 12px`, `flex-wrap: nowrap`).
- **Left Story Panel:** `width: 276px`, `top: 68px`, `padding: 14px`, `border-radius: 12px`.
- **Right Metrics Column:** `width: 184px`, `top: 68px`, `gap: 6px`, tiles `padding: 9px 12px`, `border-radius: 10px`.
- **Bottom Component Dock:** Centered, `height: 38px`, `padding: 4px 6px`, `border-radius: 10px`.
- **Control Radius:** `7px` for buttons, stage tabs, and segmented switches (`6px` for inline code blocks). **Never** wrap rectangular panels or status labels in `999px` capsule pills.

---

## 5. Anti-Slop Component Rules (Strictly Enforced)

1. **No AI-Generated Status Badges:**
   - **Forbidden:** Tinted rounded-full pill badges (`background: rgba(52,211,153,0.16); border: 1px solid #34d399; border-radius: 999px;`).
   - **Required:** Plain inline editorial header — a `5px` circular status dot + `10px` uppercase monospace label (`BOTTLENECK`, `FIX`, `KEDA`, `HPA`) on transparent background, separated by `1px solid var(--border-hairline)` dividers.
2. **No Floating 3D Pill Clutter in Macro View:**
   - In `MACRO` overview, each of the 5 nodes displays **only 1 monochrome dark-glass nameplate** (`#090b10` @ `82%` alpha, `1px` hairline border `rgba(255,255,255,0.14)`, crisp `#f3f5f8` title + `#8b93a3` mono status).
   - Secondary diegetic detail tags (`KV CACHE`, `vllm_waiting`, `STREAM LAG`, `PODS`) are **hidden in MACRO** and fade in cleanly **only in MESO/MICRO zoom** when inspecting a component closely, using the same monochrome hairline style (zero neon gradient fills).

---

## 6. 3D Liquid Glass & Camera Invariants

1. **Bevel-Only Fresnel (Prevents Low-Angle White Blowout):**
   - Rim reflection must be masked to the curved bevel (`bevelMask = 1.0 - smoothstep(0.62, 0.92, abs(N.y))`).
   - Flat horizontal top/bottom glass faces must NEVER trigger grazing-angle Fresnel blowouts when orbited down to side elevation.
   - Final RGB luminance on glass edges is hard-clamped via soft shoulder (`color / (1.0 + color * 0.55)`) so highlights stay silky silver-copper/ice-blue and never clip to flat solid `#ffffff`.
2. **Camera Elevation Guardrails:**
   - `OVERVIEW_PRESET`: `beta = 0.31 * PI` (~56°), `radius = 40`.
   - `lowerBetaLimit = 0.16 * PI` (~29°), `upperBetaLimit = 0.39 * PI` (~70°) — prevents extreme edge-on flattening where nodes and labels collide visually.
3. **Eco 30fps Stability:**
   - `preserveDrawingBuffer: true`, `1024px` PCF shadows, zero post-processing bloom passes.

---
name: Chatbot Scale Lab · stage diagrams
description: Drafting-table isometric diagrams of the KEDA chatbot scale lab, where every block is a Kubernetes object and every line a protocol.
colors:
  ground: "#f4f6f8"
  grid: "#e3e7ec"
  plate-cluster: "#eceff3"
  plate-control: "#e7eaef"
  plate-namespace: "#f9fafb"
  plate-pool: "#eff2f6"
  plate-side: "#d5dbe2"
  plate-border: "#b9c3ce"
  ink: "#17202b"
  muted: "#4b5866"
  body-top: "#ffffff"
  body-front: "#e7ebef"
  body-right: "#d5dbe2"
  role-external: "#5b6878"
  role-ingress: "#2563eb"
  role-compute: "#475569"
  role-data: "#0f766e"
  role-model: "#b7860b"
  role-control: "#4b5563"
  tint-external: "#eef1f4"
  tint-ingress: "#e3ecfd"
  tint-compute: "#e9edf2"
  tint-data: "#dcf1ee"
  tint-model: "#f8efd2"
  tint-control: "#eceef1"
  status-saturated: "#ea580c"
  status-failing: "#dc2626"
  status-text-saturated: "#c2410c"
  status-text-failing: "#b91c1c"
  focus: "#2563eb"
  accent: "#1d4ed8"
  edge-data: "#334155"
  edge-control: "#6b7785"
  dot-request: "#1d4ed8"
  dot-response: "#0f766e"
  dot-signal: "#4b5563"
  pod-pending: "#8b97a6"
  surface: "#ffffff"
  surface-2: "#eef1f4"
  border: "#d3d9e0"
  border-strong: "#aab4bf"
  sim-bg: "#e9edf2"
  dark-ground: "#0f141b"
  dark-grid: "#18202a"
  dark-plate-cluster: "#131a22"
  dark-plate-control: "#161c24"
  dark-plate-namespace: "#18212b"
  dark-plate-pool: "#1c2632"
  dark-plate-side: "#0a0e13"
  dark-plate-border: "#334252"
  dark-ink: "#e6edf3"
  dark-muted: "#a6b3c0"
  dark-body-top: "#273342"
  dark-body-front: "#1d2733"
  dark-body-right: "#161e28"
  dark-role-external: "#9aa8b8"
  dark-role-ingress: "#60a5fa"
  dark-role-compute: "#a7b4c4"
  dark-role-data: "#2dd4bf"
  dark-role-model: "#facc15"
  dark-role-control: "#9aa6b4"
  dark-status-saturated: "#fb923c"
  dark-status-failing: "#f87171"
  dark-status-text-saturated: "#fdba74"
  dark-status-text-failing: "#fca5a5"
  dark-focus: "#93c5fd"
  dark-edge-data: "#c3cedb"
  dark-edge-control: "#8392a3"
  dark-dot-request: "#93c5fd"
  dark-dot-response: "#5eead4"
  dark-dot-signal: "#cbd5e1"
  dark-surface: "#161d26"
  dark-surface-2: "#1d2632"
  dark-border: "#2c3846"
  dark-border-strong: "#475668"
typography:
  label-title:
    fontFamily: "Archivo, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.54 world units"
    fontWeight: 600
    lineHeight: 1.3
  label-detail:
    fontFamily: "Archivo, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.45 world units"
    fontWeight: 400
    lineHeight: 1.3
  label-state:
    fontFamily: "Archivo, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.45 world units"
    fontWeight: 500
    lineHeight: 1.3
  label-edge:
    fontFamily: "Archivo, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.4 world units"
    fontWeight: 500
    lineHeight: 1.3
  label-region:
    fontFamily: "Archivo, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.4 world units"
    fontWeight: 500
    lineHeight: 1.3
  headline:
    fontFamily: "Archivo, Helvetica Neue, Arial, sans-serif"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1.3
  subhead:
    fontFamily: "Archivo, Helvetica Neue, Arial, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.3
  base:
    fontFamily: "Archivo, Helvetica Neue, Arial, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
  title:
    fontFamily: "Archivo, Helvetica Neue, Arial, sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1.4
  body:
    fontFamily: "Archivo, Helvetica Neue, Arial, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
  control:
    fontFamily: "Archivo, Helvetica Neue, Arial, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1
  caption:
    fontFamily: "Archivo, Helvetica Neue, Arial, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.45
  mono:
    fontFamily: "JetBrains Mono, ui-monospace, Menlo, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.4
rounded:
  sm: "4px"
  md: "6px"
  lg: "8px"
spacing:
  gap: "12px"
  gap-phone: "8px"
  panel-x: "14px"
  panel-y: "12px"
components:
  button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "32px"
  button-hover:
    backgroundColor: "{colors.surface-2}"
  stage-tab:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    padding: "0 11px"
    height: "32px"
  stage-tab-selected:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.surface}"
  segmented-option-selected:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.surface}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: "26px"
  panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "12px 14px"
  mode-tag:
    backgroundColor: "{colors.sim-bg}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "4px 8px"
  component-row:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "6px 8px"
    height: "32px"
  toast:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.surface}"
    rounded: "{rounded.md}"
    padding: "8px 12px"
---

# Design System: Chatbot Scale Lab · stage diagrams

## Overview

**Creative North Star: "The Drafting Table"**

An isometric system-design drawing laid on pale cool paper. Every block is a Kubernetes object from the stage manifests and every line is a protocol. Space is organised as flat inset plates (cluster, control plane, namespace, node pool) with hairline borders and corner labels. Deployments sit on those plates as low blocks whose lids carry the role colour, and pods are small cubes on top of the lids. The camera is a true orthographic isometric view (beta = acos(1/√3)), so nothing gets perspective drama. Depth comes only from three flat face tones per block, with no lighting.

Colour and motion carry state and nothing else. Role hue says what a thing is, orange and red say it is saturated or failing, and moving dots are requests, responses and scaler polls. The interface chrome (top bar, right rail, footer legend) is plain white paper cards that keep out of the drawing's way. The dark theme swaps the paper for blueprint slate and keeps every role.

**Key Characteristics:**
- Unlit, vertex-coloured geometry: a top, front and right face tone per box, with no shadows or specular highlights in the scene.
- Role is carried by the lid, never the whole body. Bodies stay neutral paper.
- Upright, screen-aligned labels with a halo in the plate colour, each placed in a reserved slot.
- Data edges are solid with arrowheads. Control and metric edges are dashed.
- Chrome is quiet, flat cards with a single ink-filled selected state.

## Colors

A cool grey paper world with five saturated role hues and two alarm hues. Both themes define the same set of slots, so each theme is a complete swap of the palette.

### Primary
- **Ingress Blue** (`role-ingress`): lid front of ingress, edge and interceptor blocks. Its light sibling `accent` fills request dots, the range slider and text selection.
- **Focus Blue** (`focus`): the keyboard focus outline (2px, 2px offset) and the selection ring drawn around a picked block.

### Secondary
- **Data Teal** (`role-data`): Redis, Redis Streams and other data-store lids, plus response dots.
- **Model Amber** (`role-model`): the `mock-vllm` lid and the stage's model tier.
- **Compute Slate** (`role-compute`), **Control Graphite** (`role-control`), **External Grey** (`role-external`): app pods, control-plane controllers (with a dashed inner outline) and Users/loadgen.
- Each role has a pale **tint** (`tint-*`) used as the lid top face. The role hue itself goes on the lid's front face, and the right face is the role mixed 12% toward black.

### Tertiary (state)
- **Saturated Orange** (`status-saturated`): a 0.1-unit ring around a block whose slots are full, plus the waiting-request tokens piled in front of it.
- **Failing Red** (`status-failing`): the same ring and tokens when requests are being dropped or the component is failing.
- Text that carries state uses the deeper `status-text-*` values so it keeps AA contrast on plates. The rail's `--saturated`/`--failing` variables point to these.

### Neutral
- **Paper Ground** (`ground`) with a 1-unit **Grid** (`grid`) drawn at 0.022 units, extended 40 units past content so it never ends inside the frame.
- **Plates** (`plate-cluster`, `plate-control`, `plate-namespace`, `plate-pool`): nested regions. Namespace is the lightest, so it reads as raised paper. Plate sides use `plate-side` and plate edges use a 0.035-unit `plate-border` hairline.
- **Block body** (`body-top`/`body-front`/`body-right`): neutral faces shared by all components.
- **Ink** (`ink`) for titles and **Muted** (`muted`) for detail lines, region names and unused components.
- **Edges**: `edge-data` (solid) and `edge-control` (dashed). **Pod pending** (`pod-pending`) marks a starting pod.
- **Chrome**: `surface`, `surface-2` (hover/pressed), `border`, `border-strong`, `sim-bg` (Simulation/Live tag).
- **Dark theme** (`dark-*`): blueprint slate ground and plates, with brighter role hues so lids still read. On dark, busy pod ticks are near-black (#0b1016) instead of white.

### Named Rules
**The Lid Carries the Role Rule.** Role hue appears only on the lid (tint on top, hue on front), the component list swatch and the legend. Bodies, plates and chrome never take a role colour.

**The Alarm Is Earned Rule.** Orange and red mean only saturated and failing state, as rings, waiting tokens and state text. No decorative element may use them.

**The Fade, Don't Hide Rule.** A component a stage doesn't use stays in place, blended 60–62% toward the plate beneath it (`dim` 0.62 light, 0.6 dark). Its label drops to muted ink instead of fading, so it stays legible.

## Typography

**Display Font:** Archivo (with Helvetica Neue, Arial)
**Body Font:** Archivo
**Label/Mono Font:** JetBrains Mono (with ui-monospace, Menlo) for manifest paths, env values and other code

**Character:** A sober grotesque for drafting labels, paired with a mono for anything you could grep in the repo. Only three weights are loaded: 400, 500 and 600.

### Hierarchy
- **Label title** (600, 0.54 world units): component name above its block, in ink.
- **Label detail** (400, 0.45): one-line description, in muted. In a clean embed it is the first thing dropped when space is short.
- **Label state** (500, 0.45): the live line ("49 waiting", "2 pods · 6 slots"), in ink, `status-text-*` or muted.
- **Label edge / region** (500, 0.4): protocol names on edges and corner names on plates, in muted.
- **Headline** (600, 17px; 15px on phones): stage title in the rail.
- **Title** (600, 13px): rail panel headings. The inspector heading is 15px.
- **Body** (400, 13px, 1.5): stage description in muted.
- **Control** (500, 13px): buttons, tabs, segmented options, component rows.
- **Caption** (400, 12px, 1.45): hints, legend, sim line, spec lists, facts.
- **Mono** (400, 12px): manifest paths and env values. Numeric outputs use tabular figures.

### Named Rules
**The Eleven Pixel Floor Rule.** Scene labels aim for at least 11px on screen for the smallest label (edge/region). Label scale grows in 0.05 steps up to 2×, and stops at the step before any new collision between component labels.

**The Upright Ink Rule.** Scene text is always billboarded, screen-aligned and drawn in a later rendering group, so geometry never covers it. A halo in the colour of the plate beneath (stroke width 0.22 × font size, minimum 2px) lets it cross lines and overhang a plate edge. Text never lies on the ground plane.

## Layout

- **Scene:** a full-bleed canvas behind a pointer-transparent UI layer. Requests flow left to right (Users → ingress → app → model) along a request-path row. The control plane sits in a band behind that row, and Prometheus and Redis sit in front. Component labels get reserved widths (deployment 4.4, controller 5.4, other 4.5 world units × label scale) so a growing state line never pushes into a neighbour. Edge labels go wherever they cover the fewest outlines, and region labels sit in the plate's front corner.
- **Framing:** the orthographic fit leaves room for the chrome (top bar, rail, footer are fit obstacles), so the drawing never sits under a panel.
- **Standalone desktop:** a 46px top bar inset 12px from three sides. A 300px right rail (270px under 1180px) runs from 70px to the bottom gap and holds stacked panels 10px apart. The footer card sits bottom-left with the sim line and legend.
- **Phones (≤720px):** the gap becomes 8px. Only the data-source switch stays in the bar, and stage tabs scroll horizontally with an edge fade and snapping. The stage head pins under the bar, its description clamped to two lines. Rail panels become a bottom sheet (max 48vh) opened from a row of toggles. The legend moves into its own sheet.
- **Clean embed (`?clean=1`):** the top bar, stage head, rail and footer are removed. The only chrome left is a small title chip bottom-left (16px inset, stage name plus Simulation/Live tag). Detail lines drop before labels shrink below the floor.
- **Export PNG:** 1600×900, reframed with a 4% margin, rendered from the canvas only.

## Elevation & Depth

The scene has no shadows, lighting or fog. Depth comes from isometric projection and three fixed face tones per box: top, front (−Z) and right (+X). Plates are shallow slabs with `plate-side` faces, and blocks are a neutral body under a 0.08-unit role lid. Hierarchy comes from nesting plates and plate tones, not from height.

The chrome is the only place with shadows, and they are soft and ambient.

### Shadow Vocabulary
- **Panel (light)** (`box-shadow: 0 1px 2px rgba(23, 32, 43, 0.06), 0 4px 12px rgba(23, 32, 43, 0.06)`): top bar and rail/footer cards.
- **Panel (dark)** (`box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3), 0 6px 16px rgba(0, 0, 0, 0.28)`): the same cards on slate.

### Named Rules
**The Three Faces Rule.** Every 3D form is unlit, with exactly three flat face colours. Adding lights, gradients or glow breaks the drawing.

## Shapes

- **Scene:** right-angled rectangles only. Plates and blocks are axis-aligned boxes, and pods are cubes (0.46 units on a 0.6 pitch). Busy slots are flat ticks (0.09 units) on the pod, and waiting requests are small tokens (0.22 × 0.12) queued in steps of 0.34 along the incoming edge.
- **Line weights (world units):** grid 0.022 · plate border 0.035 · data edge 0.075 solid · control edge 0.06 dashed (0.3 dash / 0.2 gap) · controller inner outline 0.05 dashed (0.22 / 0.14) · status ring 0.1 at 0.2 pad · selection ring 0.06 at 0.4 pad · arrowhead 0.42 long × 0.38 wide.
- **Chrome:** gently rounded cards (8px), controls (6px), segmented options and tags (4px), and 1px borders.

## Components

### Buttons
- **Shape:** 6px radius, 32px tall, 12px side padding, 1px `border`.
- **Default:** surface fill, ink text.
- **Hover / Active:** `surface-2` fill with `border-strong`, and `border` fill while pressed. Toggled-on buttons (`aria-pressed`) keep the hover look. Transitions are 150ms ease-out on colour only.
- **Disabled:** 0.55 opacity, not-allowed cursor.

### Stage tabs and segmented switch
- **Tabs:** transparent, muted text. Hover gives `surface-2` with ink, and the selected tab is solid ink with surface text.
- **Segmented (Simulation | Live):** a 2px inset track with a 1px border. Options are 26px tall with a 4px radius, and the pressed option is solid ink.

### Cards / Containers
- **Corner Style:** 8px.
- **Background:** `surface`, 1px `border`, panel shadow.
- **Internal Padding:** 12px 14px.

### Inputs
- **Range slider:** full width, 24px tall, native control tinted with `accent`.
- **Focus:** a global 2px `focus` outline with 2px offset.

### Component list (signature)
- Rows at least 32px tall, with a 10×6 role swatch before the name and the kind right-aligned in muted. A selected row gets `surface-2` with `border-strong`. Unused components drop the name to muted.

### Mode tag and legend
- **Tag:** 12px/600, 4px 8px padding, 4px radius, `sim-bg` fill. It says "Simulation" or "Live" and is never hidden, including in the clean embed.
- **Legend:** inline SVG glyphs of the scene's own marks (solid and dashed arrow, dots, role swatches, pod states, rings) with 12px muted labels.

### Scene block (signature)
- A neutral body with a role lid on top and pods on the lid. Running pods are solid cubes in the role colour with a grid of slot ticks on top: filled ticks for busy slots, darker empty ticks for idle ones. Pods that are not running are drawn as wire-cube frames, with starting pods in `pod-pending`. A status ring appears only while the block is saturated or failing. The label stack is title, then detail, then state.

### Motion
- Request and response dots move along data paths at 7 units/s, and scaler-poll signals along control paths at 5 units/s. Spawns are capped (900 dots, 96 signals, 480 tokens).
- Eco mode (the default, and `fps=60` turns it off) caps rendering at about 30fps. The host can stop rendering with `viz-pause`/`viz-resume`.
- **Reduced motion** (`prefers-reduced-motion`): no dots or signals spawn and existing ones are cleared. State keeps updating (rings, ticks, waiting tokens, labels) and CSS transitions drop to 0ms.
- Toast: fades and rises 8px over 200ms ease-out.

## Do's and Don'ts

### Do:
- **Do** map every block, edge and label to a real object, process or protocol in the stage manifests.
- **Do** keep role colour on the lid and the matching swatch/legend glyph only.
- **Do** use `status-text-*` (not `status-*`) when state is written as text.
- **Do** dim unused components toward their plate and keep their label in muted ink.
- **Do** keep the Simulation/Live tag visible in every mode, including the clean embed.
- **Do** define every new colour in both palettes, light and dark.

### Don't:
- **Don't** add lighting, shadows, glow or gradients to scene geometry.
- **Don't** lay text on the ground plane or let geometry cover a label.
- **Don't** use orange or red for anything other than saturated or failing state.
- **Don't** show latency, cost or throughput numbers in simulation mode.
- **Don't** let any chrome other than the title chip appear in a clean embed.

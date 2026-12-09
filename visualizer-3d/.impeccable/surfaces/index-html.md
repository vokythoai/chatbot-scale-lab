---
version: 1
slug: "index-html"
primary_target: "index.html"
related_targets: []
---

# Surface: chatbot-scale-lab 3D visualizer (index.html)

Mode: Read (embedded cover, understand a stage) with an Operate layer (standalone lab controls, LIVE mode).
Audience/job: series readers identify every component of a stage, follow the request path, and spot the bottleneck; lab users drive load and watch their kind cluster.
Constraints: Babylon.js 7 + Vite TS; keep URL params, postMessage pause/resume, LIVE, Export PNG, load controls. Light default, dark via `?theme=dark` or host `viz-theme` message. Simulation shows modelled state only, labelled.
Memorable moment: the bottleneck component turns amber/red and the waiting requests visibly pile up in front of it while the dashed control edge shows the scaler reacting (or not).
Unresolved: final benchmark numbers (not shown until published).

## Direction contract

THESIS: An isometric system-design drawing of the real lab, where every block is a Kubernetes object and every line a protocol. Refuses the glowing-capsule "AI infra" scene with abstract icon pods and fake metrics.

OWN-WORLD: Drafting-table isometric: pale cool paper ground with a fine isometric grid; regions as flat inset plates with hairline borders and corner labels (cluster, namespace, node pool); deployments as low blocks tinted by role on top (ingress blue, compute slate, data teal, model amber, control-plane graphite dashed); pods as small cubes on the block, busy slots filled. Ink labels stand upright and screen-aligned (amended: text laid on the ground was skewed and unreadable at embed size), each in a reserved slot clear of edges and outlines. Dark theme inverts to blueprint-slate, same roles.

STORY: The reader sees the stage's topology, watches requests travel left to right, sees which component saturates and which scaler responds, and leaves able to redraw the diagram.

FIRST VIEWPORT: Full-bleed isometric diagram, flow left (Users) to right (mock-vllm), control plane in a band behind; stage switcher top-left; a compact legend and simulation label bottom-left; metrics rail right in standalone, hidden in clean embed.

FORM: Isometric architecture diagram (pinned by user brief: 3D, system-design style). seed: none (direction pinned by user brief)

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

# VClockLab — Vector Clock & Causality Visualizer

Interactive distributed-systems utility for simulating vector clocks, Lamport timestamps, causal message passing, and concurrent write conflicts.

## Endpoints
- `GET /` — Responsive dark/light web app with live SVG swimlane diagram.
- `GET /health` — Health check returning `{"ok":true}`.
- `POST /api/simulate` — Computes vector clocks, Lamport timestamps, causal edges, and all concurrent event pairs.
- `POST /api/compare` — Compares two vector clocks (`BEFORE`, `AFTER`, `EQUAL`, `CONCURRENT`) and computes their least upper bound (LUB) merge.
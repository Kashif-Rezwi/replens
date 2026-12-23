# AI Usage Log — Replens

> Brief, truthful record of what was delegated to AI, how outputs were verified, and real AI mistakes or failures caught and fixed during development.

## 1. AI Tools & Workflow

- **Tools used:** Antigravity IDE coding agents (Gemini models), `pdftotext` for ground-truth verification of `.context/AI_Engineer_Hiring_Assignment.pdf`, Vitest for deterministic unit checks, and headless Chrome (`agent-browser`) for live end-to-end visual & frame-by-frame telemetry audits.
- **Verification discipline:** No AI-generated citation, biomechanics formula, overlay alignment, or LLM prompt was trusted blindly. Every PDF citation was verified against extracted `pdftotext` output (`Ref p. = Combined PDF p. - 3`), every vision update was inspected against raw per-frame JSON dumps on real video playback, and every slice ended with `vitest`, `tsc --noEmit`, `next build`, and live browser checks.

## 2. Delegated vs. Manually Verified

| Phase / Slice | Delegated to AI | Human Inspection & Verification |
|---|---|---|
| Phase 0: Init & Pre-Code Audit | Scaffolded `AGENTS.md`, `docs/architecture.md`, v1 spec, and tracking stubs | Audited all docs strictly against raw `pdftotext`; caught fabricated "PDF verified" claim, misattributed citations, and tracked PDF; moved PDF to gitignored `.context/` and purged git history |
| Slice 1: Scaffold, Upload & Pose Overlay | Built Next.js 15 app, `src/lib/types.ts`, `poseTracker.ts`, `VideoUploader`, `AnnotatedPlayer` | Tested live drops in browser; caught `useEffect` self-abort bug, `loadedmetadata` race, MediaPipe singleton timestamp collision, and WASM version mismatch |
| Slice 2: Barbell Tracker, Occlusion & Reps | Built `barTracker.ts`, `occlusion.ts`, `repSegmenter.ts`, unit tests, and inspection UI | Exported and audited all per-frame JSON entries on `Back Squat (side view).mp4`; caught 30 fps interval aliasing (`9.9 fps`), WebGL cold-start skip, Frame-0 plate background freeze, BlazePose bottom scale collapse, and heavy-model truncation at `5.733 s` |
| Slice 3: Skill JSON, Evaluator, `/api/analyze` & Report | Extracted 14-rule `skills/barbell-squat.json`, built `loadSkill`, `evaluateRules`, `synthesizeFeedback`, API routes, `ReportPanel`, and unit tests | Audited all 22 rendered cards via live screenshots; caught deprecated Gemini model choice, `useEffect` rerun-abort race, substring uncertainty bleed across cards, empty-response failover bug, and hanging `.env` model timeout |
| Slice 4: `/api/detect`, Polish, Evidence & Docs | Built privacy-first `/api/detect` (`detectSuitability.ts` + `frontalViewRatio`), prompt honesty fix, serverless config, live screenshots, and final docs | Verified `27/27` Vitest tests, production `next build`, live `Back Squat (side view).mp4` gatekeeper + live disk rule-edit diff (`4a4e0a4d6b2e → fbf376eea74e`), and git/secret hygiene |

## 3. Meaningful AI Mistakes / Failures Caught & Corrected

### 1. Unverified PDF-read claim, citation mislabels & tracked PDF (Phase 0)
- **What went wrong:** AI claimed the full 38-page PDF had been read and verified, yet misattributed `Ref p. 14` to *"Generating hip drive"* (actually *"Loaded Human Movement"*), misquoted `Ref p. 27` bar knurl dimensions, conflated *"flopping forward"* (`Figure 2-22`) with `hip-drive`, and placed the hiring PDF inside tracked `docs/reference/`.
- **How caught & fixed:** Strict pre-code audit against `pdftotext` of Combined PDF pp. 4–38 verified all 30+ quotes and `Ref = PDF - 3` page numbers with 0 misses; moved PDF to gitignored `.context/` and purged it from git history (`git log --all --stat` verified).

### 2. `useEffect([videoUrl])` self-abort + MediaPipe singleton reuse (Slice 1)
- **What went wrong:** First browser drop silently aborted itself because `abortRef.current?.abort()` ran in `useEffect([videoUrl])` cleanup on re-render; second drop stalled at `5%` due to attaching `loadedmetadata` after setting `video.src` and caching a single `VIDEO`-mode `PoseLandmarker` across uploads (causing monotonic timestamp crashes).
- **How caught & fixed:** Live browser upload test caught both immediately. Switched to unmount-only cleanup with `videoUrlRef`, attached listeners before `src`/`load()`, and created/closed fresh landmarkers per run while caching only the WASM `FilesetResolver`.

### 3. 30 fps interval-aliasing bug (`9.9 fps`) & missed multi-rep detection (Slice 2)
- **What went wrong:** `mediaTime - lastSampledMediaTime >= 1/15` (`66.67 ms`) had zero tolerance, so 2-frame deltas on 30 fps video (`66.6 ms`) missed the threshold and sampled every 3rd frame (`~9.9 fps`). Combined with a 5-frame smoothing window and strict gap skipping, Rep 1 disappeared completely (detecting only `1 rep` instead of `2`).
- **How caught & fixed:** Read-only code audit on `Back Squat (side view).mp4` exposed the aliasing math. Switched to time-aware `0.25 s` smoothing, `0.4 s` gap bridging for segmentation only, per-rep heel baselines, and eventually deterministic stepped-seek capture (`15.2 fps`, catching both reps cleanly).

### 4. WebGL cold-start frame skip, Frame-0 plate background freeze & BlazePose bottom scale collapse (Slice 2)
- **What went wrong:**
  - Unwarmed WebGL shader compilation skipped `0.0–4.9 s` on cold loads.
  - A full-plate `0.9 × outerRadius` ZNCC patch with EMA template drift (`alpha = 0.08`) locked onto bright ceiling rings when seeded on Frame 0 and froze for 25 frames (`f#18–42`).
  - Under full black bumper-plate occlusion at bottom, `pose_landmarker_full` dropped 10/116 frames and shrank torso/thigh/foot segments `25–45%`, fabricating `-0.481` shallow depth and `0.72` heel lift on flat shoes.
- **How caught & fixed:** Exporting and auditing all 116 raw `FrameData` + `BarTrackPoint` entries in Chrome exposed every failure. Fixed with offscreen-canvas shader warm-up, `pose_landmarker_heavy` + `IMAGE`-mode retry + video-wide side lock (`0` dropouts), inner-core (`<= 0.50 × outerRadius`) frozen-seed circular ZNCC + separate outer-disc `radiusNorm` + `corr(barY, hipY) >= 0.5` validation (`auto_plate` `118/120` observed, `100%` shoulder occlusion honesty), and `flagAnatomicalScaleCollapse` + standing-foot anchoring (`depthBorderline = true`, `heelLiftNorm = null`).

### 5. `pose_landmarker_heavy` capture truncation at `5.733 s` + stale overlay clamping (Slice 2)
- **What went wrong:** Free-running `video.play()` + unwarmed `imageLandmarker` let playback race ahead to `ended` while heavy inference ran, cutting capture short at `f#82` (`5.733 s` of a `7.918 s` clip), dropping Rep 2, and causing `AnnotatedPlayer` to draw `f#82`'s squatted skeleton over the `7.9 s` standing end frame.
- **How caught & fixed:** User live test & exported JSON exposed the truncation. Warmed up both `VIDEO` and `IMAGE` landmarkers, replaced free-running playback sampling with deterministic paused stepped-seek capture (`120` frames, `0.000 s → 7.878 s`, `0.04 s` tail gap, `15.2 fps`, `2 reps`), and added a `0.25 s` staleness guard clearing stale overlays.

### 6. Substring uncertainty bleed (`"ear"` in `"early"`/`"near"`, `"plate"` in `"occluded_by_plate"`) + un-timed-out/empty-response LLM failover bugs (Slice 3–4)
- **What went wrong:**
  - `collectRelevantUncertainties` used raw `.includes()` on landmark names, leaking shoulder occlusion onto bar-path cards, `"early ascent"`/`"near parallel"` onto `eye-gaze-neck`, and heel-lift-omitted onto `squat-depth`, while omitting `anatomical_scale_collapse` from `back-angle` and `hip-drive`.
  - Initial LLM setup chose deprecated `gemini-2.5-flash` from memory; later, an un-timed-out call hung `>45 s` on a local `.env` `GEMINI_MODEL=gemini-helium`, and an empty `response.text` broke out of the fallback loop without trying `gemini-3.1-flash-lite`.
  - One careless `edit_file` target (`return (`) in `page.tsx` matched both `useEffect` cleanup and JSX return, inserting a duplicate `useMemo` inside `useEffect` (`Invalid hook call`).
- **How caught & fixed:** Full 9-screenshot card audit, direct latency profiling, and live production-build testing caught every item. Replaced substring matching with explicit `UncertaintyTopic` allowlists (covered by `evaluateRules.test.ts`), removed the duplicate hook, added a `10 s` per-attempt timeout + empty-response check + 5-min unhealthy-model circuit breaker + deterministic non-side-view rules (`-69.5%` input tokens, `-66.2%` output tokens, `2.8 s` warm latency, `~$0.0022/video`), and prevented the prompt from coaching `cannot_assess` checks as form faults.

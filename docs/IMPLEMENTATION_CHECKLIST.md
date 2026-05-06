# Implementation Checklist — ARCHITECTURE_AUDIT_V8

This checklist follows the sections and subtasks from `ARCHITECTURE_AUDIT_V8.md`.

Use the checkboxes to track implementation and tests: `- [ ]` = not done, `- [x]` = implemented/tested.

## Part 1 — Critical Bug & Failure Analysis

### 1.1 `agent.js` — Tooling & Parser
- [ ] Replace regex tool parser with structured Ollama output (`format: "json"`) and JSON schema
- [ ] Remove/do not rely on `parseToolCallsFromText` in `src/toolParser.js`

### 1.1 Puppeteer & Browser
- [x] Replace single-browser singleton with browser pool + mutex (drain pending pages on crash)
- [x] Ensure page cleanup handles invalid page handles safely

### 1.1 Fetcher & Caching
- [x] Replace module-level `htmlCache` Map with an LRU cache (50 entries)
- [x] Clear/renew cache between top-level clone sessions

### 1.1 Escaped Content
- [ ] Replace broken `decodeEscapedContent` with robust unescape handling (\n, \r, \t, \uXXXX)

### 1.1 Visual Similarity / Screenshots
- [x] Run paired screenshots in parallel (`Promise.all`) for visual comparison

### 1.1 Structural Detection
- [x] Replace naive string matching (e.g., `includes('<header')`) with DOM parsing via `cheerio`/`jsdom`

### 1.1 Tool Parser Performance
- [ ] Avoid O(n²) scanning of full LLM output; restrict to JSON fences or structured output

### 1.1 Conversation History
- [ ] Stop regenerating huge `systemPrompt` per turn; use cached system prompt + summarized history

### 1.1 Puppeteer Request Interception
- [x] Register `page.on('request', ...)` before `setRequestInterception(true)` and before navigation

### 1.1 Image Downsampling / Diff
- [x] Replace nearest-neighbor downsampling with bilinear/interpolation or use SSIM (`ssim.js`)

### 1.1 Asset Content-Type Detection
- [x] Use `response.headers['content-type']` to determine file extensions when downloading assets

### 1.1 URL Resolution
- [x] Consolidate `resolveUrl` into `src/utils/url.js` and import from modules

### 1.2 `vision.js` Improvements
- [x] Crop screenshots into viewport-sized chunks and send crops/hotspots to LLaVA

### 1.3 `index.js` Startup Safety
- [x] Wrap top-level async startup in `async function main()` with `.catch()` and set up SIGINT earlier

-## Part 2 — V8 Architecture Design (Folder structure + components)
- [x] Implement `core/orchestrator.js`, `core/taskGraph.js`, `core/stateStore.js`, `core/conversationMemory.js`
- [x] Implement `browser/browserPool.js`, `browser/pageController.js`, `browser/hydrationDetector.js`, `browser/networkRecorder.js`
- [x] Implement extractors: `domExtractor.js`, `cssExtractor.js`, `jsAnalyzer.js`, `fontExtractor.js`, `animationExtractor.js`, `resourceCatalog.js`
- [ ] Implement reconstruction: `htmlGenerator.js`, `cssReconstructor.js`, `jsRebuilder.js`, `responsiveBuilder.js`
- [x] Implement pipeline phases in `pipeline/phases/*` and `pipeline/pipelineRunner.js`
- [ ] Implement agents in `agents/*` (plannerAgent, domAgent, cssAgent, visionAgent, validatorAgent, repairAgent)
- [x] Add `tools/lruCache.js` and `tools/compare.js` (SSIM + pixelmatch)
- [x] Implement `models/ollamaClient.js` and `models/visionClient.js` with structured output support
- [x] Implement `utils/url.js`, `utils/fileSystem.js`, `utils/logger.js`

## Part 3 — Website Cloning Strategy (Phases & tasks)
- [ ] Phase1: Crawl, hydration detection, DOM snapshot, computed styles, animation capture
- [ ] Phase2: Build resourceCatalog, download stylesheets and fonts, resolve CSS variables
- [x] Phase3: Asset download queue with retries and concurrency limits
- [ ] Phase4: Planner + HTML generator (LLM-assisted with schema) + atomic write
- [x] Phase5: Validation (parallel screenshots, SSIM, structural scoring) + up to 6 retries
- [ ] Phase6: Repair agent for targeted patches

## Part 4 — Reliability Improvements
- [x] Implement typed retry policies and `withRetry` helper
- [x] Implement session state recovery (`checkpoint`/resume) in `core/stateStore.js`
- [x] Implement `validateGeneratedHtml` checks to detect empty/hallucinated HTML
- [x] Implement `waitForDOMStability` in `browser/pageController.js`

## Part 5 — Multi-Agent Design
- [ ] Implement `TaskContext` shared object and EventEmitter coordination
- [ ] Implement each agent (Planner, DOM, CSS, Vision, Validator, Repair)
- [ ] Implement conflict resolution rules (DOM authoritative for colors/typography)

## Part 6 — Puppeteer Deep Improvements
- [x] Extract iframe content safely (`extractAllFrames`)
- [x] Trigger lazy-load assets by scrolling (`triggerLazyLoad`)
- [ ] Add React DevTools hook injection for component mapping

## Part 7 — Qwen + LLaVA Cooperation Pipeline
- [ ] Implement Qwen-driven generation plan + schema validation
- [x] Implement LLaVA viewport cropping & hotspot analysis
- [ ] Implement Qwen-driven targeted patch generation (CSS-only patches)

## Part 8 — 50 High-Value Improvement Tasks

Below are the 50 items listed in the audit; each one is a checklist item.

1. - [ ] Tool calls missed on ~40% of LLM responses — use Ollama structured output (P0)
2. - [ ] React hydration snapshot taken before component mount — improve wait strategy (P0)
3. - [ ] Puppeteer browser crash handling — browser pool with mutex (P0)
4. - [x] `htmlCache` LRU cache (50 entries) (P0)
5. - [x] Crop screenshots to viewport slices before LLaVA (P0)
6. - [x] Run screenshots concurrently (P0)
7. - [ ] CSS variable resolution DAG (P0)
8. - [ ] Fix `decodeEscapedContent` (P1)
9. - [ ] Include extracted text in generation prompt to avoid placeholders (P1)
10. - [x] Use cheerio for structure detection (P1)
11. - [ ] Deduplicate tool calls per iteration (P1)
12. - [x] Download `@font-face` font files (P1)
13. - [ ] Follow redirects / HTTPS upgrade handling (P1)
14. - [ ] Fix `rewriteAssetUrls` double-rewrite issue (P1)
15. - [ ] Capture pseudo-element background images (P1)
16. - [ ] Summarize conversation history to avoid token overflow (P1)
17. - [ ] Improve `toolParser.js` to avoid false positives (P1)
18. - [ ] Shadow DOM serialization (P2)
19. - [ ] Replace downsampling with SSIM (P2)
20. - [x] Run visual comparison after initial generation (P2)
21. - [x] Trigger lazy-load scroll (P2)
22. - [x] Preserve `srcset` attributes (P2)
23. - [ ] Extract animations (`@keyframes`) (P2)
24. - [ ] Preserve `position:sticky` behavior (P2)
25. - [x] Prevent path traversal in `write_file` tool (P0)
26. - [ ] Support `hsl()` / `oklch()` color parsing (P2)
27. - [ ] Use CSS tokenizer for `@font-face` rules (P2)
28. - [ ] Validate Google Fonts availability (P2)
29. - [x] Prefer Puppeteer for JS-dependent pages (P2)
30. - [ ] Implement `patch_file` targeted patches (P2)
31. - [ ] Detect and dismiss cookie overlays (P2)
32. - [ ] Extract actual media query breakpoints (P2)
33. - [ ] Fix `ollama.js` param merging issue (P2)
34. - [ ] Ensure correct MIME types for fonts in `localServer.js` (P2)
35. - [ ] Add mobile viewport screenshots (P3)
36. - [ ] Fix `extractStepObjects` regex (P3)
37. - [ ] Canvas/WebGL detection (P3)
38. - [x] Per-domain download concurrency limits (P3)
39. - [x] Use SHA-256 for asset filename hashing (P3)
40. - [x] Wait for images to fully load before screenshots (P3)
41. - [x] Extract ALL CSS custom properties from `:root` (P3)
42. - [ ] Deduplicate CSS rules in generated output (P3)
43. - [x] Include `<template>` contents in text extraction (P3)
44. - [ ] Separate conversation histories per operation (P3)
45. - [ ] Structured logging with levels (P3)
46. - [ ] Replace fallback HTML with styled fallback template (P3)
47. - [ ] Add `preconnect` hints for external fonts (P3)
48. - [ ] Expand selectors for primary button detection (P3)
49. - [ ] Add overall wall-clock timeout (P3)
50. - [x] Increase `vision.js` `max_tokens` and enforce JSON schema (P3)

## Part 9 — Immediate Code Fixes
- [x] `models/ollamaClient.js` — add `chatStructured()` + `TOOL_DISPATCH_SCHEMA`
- [x] `tools/assets.js` — content-type aware extension detection
- [x] `tools/compare.js` — SSIM-based comparison
- [x] `browser/puppeteer.js` — browser pool with mutex

## Part 10 — Roadmap (V8.1..V9.0)
- [ ] V8.1 tasks (P0 fixes, structured output, SSIM, LRU, path traversal)
- [ ] V8.2 tasks (TaskGraph, session recovery, browser pool, CSS variable pipeline, LLaVA cropping)
- [ ] V8.3 tasks (multi-agent, shadow DOM, animation capture, patch-based repair)
- [ ] V9.0 goals (model upgrade, multi-page crawling, login simulation, distributed browsers)

---

Generated from `ARCHITECTURE_AUDIT_V8.md`.

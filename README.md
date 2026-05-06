# Website Cloner Agent (MVP)

An autonomous CLI agent that clones modern websites into a local runnable version using:

- **Qwen 2.5 7B (via Ollama)** as the reasoning/conversation brain
- **Puppeteer** for rendered DOM extraction and browser-accurate capture
- **LLaVA 7B (optional)** for screenshot-based visual analysis
- **Asset localization + rewrite pipeline** for offline clone rendering

Built for deadline-driven demos: stable cloning flow, visible agent reasoning in terminal, and believable visual reconstruction.

---

## 1) Project Vision

The goal is not pixel-perfect scraping. The goal is to build a **credible autonomous cloning agent** that can:

1. accept a URL  
2. render real page state in browser  
3. extract HTML/CSS/assets  
4. localize and rewrite assets safely  
5. generate `output/index.html`  
6. serve and validate clone quality with screenshot comparison  
7. narrate decisions in terminal like an intelligent coding agent

---

## 2) Core Architecture

High-level flow:

`User Input -> LLM Intent Routing (Qwen) -> Clone Pipeline -> Visual Validation -> Optional Repair`

### Brains

- **Reasoning Brain:** `qwen2.5:7b` (chat + intent routing + orchestration behavior)
- **Visual Brain:** `llava:7b` (optional screenshot interpretation)

### Runtime Engines

- **Browser Engine:** Puppeteer (rendered page, JS hydration awareness, screenshots)
- **Pipeline Engine:** phased workflow in `src/pipeline/pipelineRunner.js`
- **Agent Logger:** human-readable monologue-style logs in `src/agentLogger.js`

---

## 3) End-to-End Pipeline

The pipeline runs as a sequence of reliable phases:

### Analyze
- Open target page in Puppeteer
- Trigger lazy-loading by scrolling
- Capture fully rendered HTML (`page.content()`)
- Extract text + iframe data

### Extract
- Collect network assets (stylesheets/scripts/images/fonts)
- Extract computed styles from rendered DOM
- Download linked CSS and resolve CSS variables

### Download
- Download images
- Download assets referenced inside CSS (`url(...)`)
- Download page-level styles/scripts/fonts
- Use retries + progress bars for robustness

### Rewrite
- Rewrite HTML asset references (`src`/`href`/`srcset`) to local paths
- Rewrite CSS `url(...)` references to local paths
- Preserve inline hydration scripts safely

### Generate
- Write final clone to `output/index.html`
- Validate structural sanity (html/head/body/text checks)

### Validate
- Serve clone locally via HTTP
- Capture screenshots: original vs clone
- Compare with pixel + SSIM metrics
- Emit quality-oriented agent decision logs

### Repair (MVP)
- Apply targeted scale correction only when real mismatches are detected
- Keep repair bounded and non-destructive

---

## 4) Agent Workflow (Terminal UX)

The terminal is designed to feel like a real autonomous agent:

- **THINKING**: intent and motivation
- **PLAN**: next action summary
- **OBSERVE**: runtime findings
- **DECISION**: why a branch was chosen
- **VALIDATION**: quality checks
- **REPAIR**: correction attempts

The log system is human-readable and demo-focused (minimal noisy telemetry).

---

## 5) Tooling + Key Modules

### Core
- `src/agent.js` -> LLM-first intent routing + chat/clone dispatch
- `src/index.js` -> CLI runtime loop
- `src/pipeline/pipelineRunner.js` -> main clone pipeline
- `src/core/orchestrator.js` -> phase orchestration/checkpoints

### Browser / Extraction
- `src/browser/pageController.js` -> page lifecycle + network interception
- `src/puppeteer.js` -> screenshots + render metrics collection
- `src/extractors/*.js` -> DOM/CSS/iframe extraction logic

### Assets / Rewrite
- `src/assets.js` -> downloading, retry handling, URL rewriting helpers

### Vision / Compare
- `src/compare.js` -> pixel diff + SSIM
- `src/vision.js`, `src/models/visionClient.js` -> LLaVA-driven analysis

### Logging
- `src/agentLogger.js` -> cinematic terminal narration
- `src/utils/logger.js` -> JSONL event logging

---

## 6) Puppeteer Usage (Why It Matters)

Static HTTP fetch cannot reliably clone modern JS-heavy pages. Puppeteer is used to:

- execute JavaScript and hydration
- capture real rendered DOM
- observe lazy-loaded content/assets
- intercept and record requested resources
- capture comparable screenshots under controlled viewport

This is the backbone of visual fidelity for React/Next-like sites.

---

## 7) Ollama + Model Setup

### Prerequisites
- Node.js 18+
- [Ollama](https://ollama.com/) installed and running

### Pull models
```bash
ollama pull qwen2.5:7b
ollama pull llava:7b
```

### Environment variables (optional)
- `OLLAMA_BASE` (default: `http://127.0.0.1:11434`)
- `OLLAMA_MODEL` (default: `qwen2.5:7b`)
- `OLLAMA_VISION_MODEL` (default: `llava:7b`)

If `llava:7b` is missing/unavailable, visual refinement gracefully degrades and clone still runs.

---

## 8) Installation & Run

```bash
npm install
npm run dev
```

Or:
```bash
npm start
```

---

## 9) CLI Usage

### Clone
```bash
clone https://example.com
clone scaler.com
```

### Improve last clone
```bash
improve
```

### Help / conversation
```bash
help
hi
what can you do?
```

### Image/screenshot guidance (chat routing)
```bash
analyze-image ./hero.png
compare screenshots
```

---

## 10) Outputs

- Clone HTML: `output/index.html`
- Downloaded assets: `output/assets/**`
- Visual compare screenshots: `output/compare/*.png`
- Logs: `output/logs/agent.log`

---

## 11) Folder Structure

```text
src/
  agent.js
  index.js
  agentLogger.js
  pipeline/
    pipelineRunner.js
  browser/
    pageController.js
    browserPool.js
    networkRecorder.js
  extractors/
    domExtractor.js
    cssExtractor.js
    iframeExtractor.js
  models/
    ollamaClient.js
    visionClient.js
  core/
    orchestrator.js
    retryPolicy.js
    stateStore.js
  assets.js
  compare.js
  vision.js
output/
  index.html
  assets/
  compare/
  logs/
tests/
  smoke_clone.js
  *.test.js
```

---

## 12) Validation Pipeline

The validation step compares original and clone screenshots and combines:

- pixel-level diff ratio
- SSIM similarity
- optional LLaVA interpretation

Then the agent produces a quality-oriented decision message and optionally applies bounded repair logic.

---

## 13) Current Limitations

- Not guaranteed pixel-perfect on highly dynamic/authenticated apps
- Some anti-bot/CDN-protected sites may partially fail
- Vision refinement may timeout on weaker local machines
- Script-heavy frameworks can still produce edge-case hydration differences
- Asset rewrite handles common patterns but not every proprietary runtime loader

---

## 14) Roadmap

- richer tool-calling orchestrator with deeper LLM action planning
- iterative visual repair loops (targeted CSS correction)
- stronger framework-specific handling (Next.js / Nuxt / SPA routers)
- better long-page segmentation validation
- optional distributed browser workers for larger batch cloning

---

## 15) Demo Notes

For best demo results:

1. use stable marketing/landing pages
2. keep Ollama and models warmed up before presentation
3. run `clone <domain>` and show agent narration + output page side-by-side
4. highlight `output/compare` artifacts to demonstrate objective validation


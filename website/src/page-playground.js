/// page-playground.js - Next-Level Interactive JSONL Checker & Visualizer.
/// Features:
/// 1. Interactive SVG Witness Graph Engine with cycle witness highlighting
/// 2. Concurrent Execution Timeline (Waterfall swimlane view)
/// 3. Formal Verification Report with Adya anomaly classification
/// 4. Pro editor with live telemetry counters, JSONL formatter, and hotkeys

import { renderLayout } from './layout.js';
import { icons } from './icons.js';
import { samples } from './samples.js';
import { inspectHistory, witnessEdges, MAX_BYTES } from './history-input.js';
import { loadWasm, checkHistory, isLoaded, onStatusChange } from './wasm-loader.js';

export function renderPlayground() {
  renderLayout(`
    <div class="container">
      <section class="playground-section">
        <!-- Workspace Header -->
        <div class="workspace-header">
          <div class="workspace-title-group">
            <h1>Check a transaction history</h1>
            <p>
              Find isolation anomalies in a recorded database transaction history. The real C++ checker runs locally through WebAssembly.
            </p>
          </div>
          <div class="workspace-telemetry-badge" id="wasm-status-badge">
            <span class="pulse-dot loading" id="wasm-dot"></span>
            <span id="wasm-msg" style="color: var(--text-secondary);">Initializing WASM Engine...</span>
          </div>
        </div>

        <!-- Sample Selector Bar -->
        <div class="sample-bar">
          <span class="sample-bar-label">Test Histories:</span>
          <div class="sample-chips" id="sample-chips"></div>
        </div>

        <div class="check-steps">
          <div><b>1 · Choose input</b><span>Try the clean example, or upload a JSONL trace.</span></div>
          <div><b>2 · Run checker</b><span>Review the selected example, then run the real engine.</span></div>
          <div><b>3 · Read evidence</b><span>Start with the verdict; inspect the returned witness and timeline.</span></div>
        </div>
        <p id="sample-description" class="sample-description" aria-live="polite"></p>
        <div id="check-summary" class="check-summary" role="status" aria-live="polite">Ready for a trace.</div>
        <!-- Split Workspace Grid -->
        <div class="workspace-grid">
          <!-- Left Panel: Input History & Editor -->
          <div class="panel-container">
            <div class="panel-toolbar">
              <div class="panel-heading-group">
                <span class="panel-heading">History input (JSONL)</span>
                <span class="panel-meta-counter" id="editor-counter">0 events</span>
              </div>
              <div class="panel-btn-group">
                <label class="file-upload-btn" title="Upload local .jsonl or .txt history">
                  ${icons.upload}
                  <span>Upload</span>
                  <input type="file" accept=".jsonl,.json,.txt" id="file-input" />
                </label>
                <button class="btn btn-ghost btn-sm" id="format-btn" title="Trim blank lines and surrounding whitespace without changing numeric values">
                  ${icons.terminal}
                  <span>Trim</span>
                </button>
                <button class="btn btn-primary btn-sm" id="check-btn" disabled>
                  ${icons.play}
                  <span>Run Check</span>
                  <kbd>Ctrl+↵</kbd>
                </button>
              </div>
            </div>

            <div class="editor-wrapper">
              <textarea
                class="editor-textarea"
                id="editor" aria-label="Transaction history JSONL"
                placeholder="Paste JSONL history here or select an example above..."
                spellcheck="false"
              ></textarea>
              <div class="editor-statusbar">
                <div id="editor-stats-left">Lines: 0 | Bytes: 0 B</div>
                <div id="editor-stats-right">Format: Jepsen/Elle List-Append</div>
              </div>
            </div>
          </div>

          <!-- Right Panel: Visualizer & Verification Results -->
          <div class="panel-container">
            <div class="panel-toolbar">
              <div class="viz-tabs">
                <button class="viz-tab-btn" aria-pressed="false" data-view="graph" id="tab-graph">
                  ${icons.graph}
                  <span>Witness graph</span>
                </button>
                <button class="viz-tab-btn" aria-pressed="false" data-view="timeline" id="tab-timeline">
                  ${icons.timeline}
                  <span>Timeline</span>
                </button>
                <button class="viz-tab-btn active" aria-pressed="true" data-view="report" id="tab-report">
                  ${icons.shield}
                  <span>Report</span>
                </button>
              </div>

              <div class="panel-btn-group">
                <button class="btn btn-ghost btn-sm" id="copy-report-btn" disabled title="Copy verification markdown report">
                  ${icons.copy}
                  <span>Copy Report</span>
                </button>
                <button class="btn btn-ghost btn-sm" id="clear-btn">
                  ${icons.x}
                  <span>Clear</span>
                </button>
              </div>
            </div>

            <div class="viz-content-container" id="viz-viewport">
              <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; color: var(--text-muted); padding: 40px; text-align: center;">
                <div style="margin-bottom: 12px; color: var(--text-dim);">${icons.graph}</div>
                <span style="font-family: var(--font-mono); font-size: 0.88rem; color: var(--text-secondary);">Awaiting Transaction Trace</span>
                <p style="font-size: 0.8rem; margin-top: 6px; max-width: 340px;">
                  Choose a sample above or paste your own JSONL history, then click <strong>Run Check</strong>. A clean result means no supported anomaly was observed in this history, not that your database is bug-free.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  `);

  // DOM Elements
  const editor = document.getElementById('editor');
  const checkBtn = document.getElementById('check-btn');
  const clearBtn = document.getElementById('clear-btn');
  const formatBtn = document.getElementById('format-btn');
  const fileInput = document.getElementById('file-input');
  const wasmDot = document.getElementById('wasm-dot');
  const wasmMsg = document.getElementById('wasm-msg');
  const sampleChips = document.getElementById('sample-chips');
  const vizViewport = document.getElementById('viz-viewport');
  const editorCounter = document.getElementById('editor-counter');
  const editorStatsLeft = document.getElementById('editor-stats-left');
  const copyReportBtn = document.getElementById('copy-report-btn');

  let activeView = 'report';
  const summary = document.getElementById('check-summary');
  const description = document.getElementById('sample-description');
  let generation = 0;
  let disposed = false;
  function invalidate(message = 'Input changed. Run check to update the report.') {
    lastCheckResult = null; parsedTransactions = []; copyReportBtn.disabled = true;
    summary.textContent = message;
    vizViewport.textContent = message;
  }
  function selectTab(view) {
    activeView = view;
    document.querySelectorAll('.viz-tab-btn').forEach(t => { const active = t.dataset.view === view; t.classList.toggle('active',active); t.setAttribute('aria-pressed',String(active)); });
    renderActiveView();
  }
  let lastCheckResult = null;
  let parsedTransactions = [];
  let zoomLevel = 1;

  // Render Sample Chips
  samples.forEach((s, idx) => {
    const chip = document.createElement('button');
    chip.className = `sample-chip ${idx === 0 ? 'active' : ''}`;
    chip.dataset.sampleId = s.id;
    chip.textContent = s.label;
    chip.title = s.description;
    chip.setAttribute('aria-pressed',String(idx === 0));

    chip.addEventListener('click', () => {
      generation++; editor.value = s.content;
      invalidate(); description.textContent = s.description;
      sampleChips.querySelectorAll('.sample-chip').forEach(c => { c.classList.remove('active'); c.setAttribute('aria-pressed','false'); });
      chip.classList.add('active'); chip.setAttribute('aria-pressed','true');
      updateEditorStats();

    });
    sampleChips.appendChild(chip);
  });

  // Set default sample (G0)
  if (samples[0]) {
    editor.value = samples[0].content;
    description.textContent = samples[0].description;
    updateEditorStats();
  }

  // Update editor telemetry counters
  function updateEditorStats() {
    const text = editor.value;
    const lines = text.split('\n').filter(l => l.trim().length > 0 && !l.trim().startsWith('#'));
    const bytes = new Blob([text]).size;
    editorCounter.textContent = `${lines.length} events`;
    editorStatsLeft.textContent = `Lines: ${text.split('\n').length} | Candidate events: ${lines.length} | Size: ${formatBytes(bytes)}`;
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  editor.addEventListener('input', () => { generation++; updateEditorStats(); invalidate(); description.textContent = ''; sampleChips.querySelectorAll('.sample-chip').forEach(c => {c.classList.remove('active'); c.setAttribute('aria-pressed','false');}); });

  // WASM Lifecycle
  onStatusChange((state, message) => {
    wasmDot.className = `pulse-dot ${state === 'ready' ? 'active' : (state === 'error' ? 'error' : 'loading')}`;
    wasmMsg.textContent = state === 'ready' ? 'C++20 Engine Ready (WASM)' : message;
    checkBtn.disabled = state !== 'ready';
    if (state === 'error') invalidate('Checker unavailable. Reload the page to retry.');
  });

  loadWasm().then(() => { if (!disposed) { wasmDot.className = 'pulse-dot active'; wasmMsg.textContent = 'Checker ready'; checkBtn.disabled = false; } }).catch(() => {});

  // Tab View Switcher
  document.querySelectorAll('.viz-tab-btn').forEach(tab => {
    tab.addEventListener('click', () => {
      selectTab(tab.dataset.view);
    });
  });

  // Hotkey: Ctrl+Enter or Cmd+Enter to run
  editor.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      if (!checkBtn.disabled) {
        executeCheck();
      }
    }
  });

  // Run Check
  checkBtn.addEventListener('click', executeCheck);

  function executeCheck() {
    invalidate('Checking history…');
    if (!isLoaded()) { invalidate('Checker unavailable; wait for loading or reload.'); return; }
    try {
      const trace = inspectHistory(editor.value);
      const result = checkHistory(trace.raw);
      if (result.error || typeof result.valid !== 'boolean' || result.status === 'invalid-input') throw new Error(result.message || 'Unexpected checker output.');
      parsedTransactions = trace.transactions;
      lastCheckResult = result;
      summary.textContent = result.status === 'inconclusive'
        ? 'Inconclusive: ' + result.message
        : result.valid ? 'No supported anomaly detected in this trace.'
        : 'Supported anomaly detected. Review the checker evidence below.';
      copyReportBtn.disabled = false;
      selectTab('report');
    } catch (err) {
      invalidate('Check not completed: ' + err.message);
    }
  }

  // Clear Button
  clearBtn.addEventListener('click', () => {
    generation++; description.textContent = ''; invalidate('Workspace cleared.');
    editor.value = '';
    lastCheckResult = null;
    parsedTransactions = [];
    updateEditorStats();
    sampleChips.querySelectorAll('.sample-chip').forEach(c => c.classList.remove('active'));
    vizViewport.innerHTML = `
      <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; color: var(--text-muted); padding: 40px; text-align: center;">
        <div style="margin-bottom: 12px; color: var(--text-dim);">${icons.graph}</div>
        <span style="font-family: var(--font-mono); font-size: 0.88rem; color: var(--text-secondary);">Workspace Cleared</span>
        <p style="font-size: 0.8rem; margin-top: 6px;">Select a sample or paste a new JSONL trace.</p>
      </div>
    `;
  });

  // Format JSONL
  formatBtn.addEventListener('click', () => {
    const lines = editor.value.split('\n');
    const cleaned = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith('#')) {
        cleaned.push(trimmed);
        continue;
      }
      try {
        JSON.parse(trimmed);
        cleaned.push(trimmed);
      } catch (e) {
        cleaned.push(trimmed);
      }
    }
    editor.value = cleaned.join('\n');
    editor.dispatchEvent(new Event('input'));
  });

  // File Upload
  fileInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const token = ++generation;
    invalidate('Reading file…');
    fileInput.value = '';
    if (file.size > MAX_BYTES) { invalidate('File exceeds the 1 MiB browser limit. Use the CLI.'); return; }
    file.text().then(text => {
      if (disposed || token !== generation) return;
      editor.value = text;
      editor.dispatchEvent(new Event('input'));
      invalidate('File loaded. Review it and run check.');
    }).catch(() => { if (!disposed && token === generation) invalidate('Unable to read file. Try another file.'); });
  });

  // Copy Markdown Report
  copyReportBtn.addEventListener('click', async () => {
    if (!lastCheckResult) {
      copyReportBtn.textContent = 'No results to copy';
      setTimeout(() => { copyReportBtn.innerHTML = `${icons.copy} <span>Copy Report</span>`; }, 1500);
      return;
    }

    const md = generateMarkdownReport(lastCheckResult, parsedTransactions);
    try {
      await navigator.clipboard.writeText(md);
      copyReportBtn.innerHTML = `${icons.check} <span>Report Copied!</span>`;
      setTimeout(() => { copyReportBtn.innerHTML = `${icons.copy} <span>Copy Report</span>`; }, 2000);
    } catch (e) { summary.textContent = 'Clipboard unavailable. Select and copy the visible report instead.'; }
  });

  // View Renderer Router
  function renderActiveView() {
    if (!lastCheckResult) return;

    if (activeView === 'graph') {
      renderGraphView();
    } else if (activeView === 'timeline') {
      renderTimelineView();
    } else {
      renderReportView();
    }
  }

  // 1. Dependency Graph View (SVG Engine with Pan/Zoom & Cycle Highlights)
  function renderGraphView() {
    const txns = parsedTransactions;
    const res = lastCheckResult;
    const cycleNodes = new Set();
    const cycleEdges = witnessEdges(res.anomalies || []);
    cycleEdges.forEach(e => { cycleNodes.add(e.from); cycleNodes.add(e.to); });
    for (const a of res.anomalies || []) (a.involved_txns || []).forEach(id => cycleNodes.add(id));
    if (txns.length > 80) { vizViewport.textContent = 'Graph omitted for more than 80 transactions. Use the report for evidence.'; return; }

    if (txns.length === 0) {
      vizViewport.innerHTML = '<div style="padding: 24px; color: var(--text-muted); font-family: var(--font-mono);">No transactions found in history to render.</div>';
      return;
    }

    // Build synthesized edges from version orders & reads
    const edges = cycleEdges;

    // Compute circular node layout
    const width = 560;
    const height = 480;
    const centerX = width / 2;
    const centerY = height / 2;
    const radius = Math.min(width, height) * 0.35;

    const nodeCoords = Object.create(null);
    txns.forEach((t, i) => {
      const angle = (2 * Math.PI * i) / txns.length - Math.PI / 2;
      nodeCoords[t.id] = {
        x: centerX + radius * Math.cos(angle),
        y: centerY + radius * Math.sin(angle),
        txn: t
      };
    });

    let svgEdgesHtml = '';
    edges.forEach(e => {
      const src = nodeCoords[e.from];
      const dst = nodeCoords[e.to];
      if (!src || !dst) return;

      const isCycleEdge = e.isCycle;
      const isSelf = e.from === e.to;
      let pathD = '';

      if (isSelf) {
        pathD = `M ${src.x} ${src.y - 20} C ${src.x - 30} ${src.y - 50}, ${src.x + 30} ${src.y - 50}, ${src.x} ${src.y - 20}`;
      } else {
        // Curve slightly for directional distinction
        const dx = dst.x - src.x;
        const dy = dst.y - src.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const normX = -dy / dist;
        const normY = dx / dist;
        const curvature = 24;
        const midX = (src.x + dst.x) / 2 + normX * curvature;
        const midY = (src.y + dst.y) / 2 + normY * curvature;
        pathD = `M ${src.x} ${src.y} Q ${midX} ${midY} ${dst.x} ${dst.y}`;
      }

      const strokeColor = isCycleEdge ? '#ef4444' : (e.type === 'ww' ? '#f59e0b' : '#38bdf8');
      const strokeWidth = isCycleEdge ? '3' : '1.75';
      const strokeDash = isCycleEdge ? '4 3' : 'none';
      const markerId = isCycleEdge ? 'arrow-cycle' : (e.type === 'ww' ? 'arrow-ww' : 'arrow-wr');

      svgEdgesHtml += `
        <path d="${pathD}" fill="none" stroke="${strokeColor}" stroke-width="${strokeWidth}" stroke-dasharray="${strokeDash}" marker-end="url(#${markerId})" opacity="0.9"/>
      `;
    });

    let svgNodesHtml = '';
    Object.keys(nodeCoords).forEach(id => {
      const n = nodeCoords[id];
      const isCycle = cycleNodes.has(parseInt(id, 10)) || cycleNodes.has(id);
      const isAbort = n.txn.outcome === 'fail';

      const strokeColor = isCycle ? '#ef4444' : (isAbort ? '#f59e0b' : '#10b981');
      const fillColor = isCycle ? '#2a161b' : '#121622';
      const pulseClass = isCycle ? 'class="graph-node-pulse"' : '';

      svgNodesHtml += `
        <g transform="translate(${n.x}, ${n.y})" cursor="pointer" title="Txn ${id}: ${n.txn.ops.map(o => `${o.op}(k${o.key})`).join(', ')}">
          <circle r="22" fill="${fillColor}" stroke="${strokeColor}" stroke-width="${isCycle ? 2.5 : 1.75}" ${pulseClass}/>
          <text text-anchor="middle" dy="4" fill="#f0f3fa" font-family="JetBrains Mono" font-size="11" font-weight="bold">T${id}</text>
          <text text-anchor="middle" dy="32" fill="${isAbort ? '#f87171' : '#9ca6bd'}" font-family="JetBrains Mono" font-size="9">${isAbort ? 'ABORT' : (n.txn.ops[0] ? `${n.txn.ops[0].op}(k${n.txn.ops[0].key})` : 'ok')}</text>
        </g>
      `;
    });

    vizViewport.innerHTML = `
      <div class="graph-viewport-wrapper" id="graph-wrapper">
        <div class="graph-canvas-controls">
          <button class="graph-ctrl-btn" id="graph-zoom-in" title="Zoom In">${icons.zoomIn}</button>
          <button class="graph-ctrl-btn" id="graph-zoom-out" title="Zoom Out">${icons.zoomOut}</button>
          <button class="graph-ctrl-btn" id="graph-zoom-fit" title="Reset View">${icons.fitScreen}</button>
        </div>

        <svg viewBox="0 0 ${width} ${height}" width="100%" height="100%" id="graph-svg" style="transition: transform 120ms ease;">
          <defs>
            <marker id="arrow-ww" viewBox="0 0 10 10" refX="18" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 1 L 9 5 L 0 9 z" fill="#f59e0b"/>
            </marker>
            <marker id="arrow-wr" viewBox="0 0 10 10" refX="18" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 1 L 9 5 L 0 9 z" fill="#38bdf8"/>
            </marker>
            <marker id="arrow-cycle" viewBox="0 0 10 10" refX="18" refY="5" markerWidth="7" markerHeight="7" orient="auto">
              <path d="M 0 1 L 9 5 L 0 9 z" fill="#ef4444"/>
            </marker>
          </defs>

          <!-- Edges Group -->
          <g id="graph-edges">${svgEdgesHtml}</g>

          <!-- Nodes Group -->
          <g id="graph-nodes">${svgNodesHtml}</g>
        </svg>

        <div class="graph-legend">
          <div class="legend-key">
            <span class="legend-line ww"></span>
            <span>Only checker-returned cycle edges</span>
          </div>
          <div class="legend-key">
            <span class="legend-line wr"></span>
            <span>Nodes use completion indices</span>
          </div>
          <div class="legend-key">
            <span class="legend-line cycle"></span>
            <span>Highlighted witness/involved transactions</span>
          </div>
        </div>
      </div>
    `;

    // Zoom controls
    const svgEl = document.getElementById('graph-svg');
    document.getElementById('graph-zoom-in')?.addEventListener('click', () => {
      zoomLevel = Math.min(zoomLevel + 0.15, 2.0);
      if (svgEl) svgEl.style.transform = `scale(${zoomLevel})`;
    });
    document.getElementById('graph-zoom-out')?.addEventListener('click', () => {
      zoomLevel = Math.max(zoomLevel - 0.15, 0.6);
      if (svgEl) svgEl.style.transform = `scale(${zoomLevel})`;
    });
    document.getElementById('graph-zoom-fit')?.addEventListener('click', () => {
      zoomLevel = 1;
      if (svgEl) svgEl.style.transform = `scale(1)`;
    });
  }

  // 2. Execution Timeline Waterfall (Swimlane concurrency view)
  function renderTimelineView() {
    const txns = parsedTransactions;
    if (txns.length > 200) { vizViewport.textContent = 'Timeline omitted for more than 200 transactions. Use the report.'; return; }
    if (txns.length === 0) {
      vizViewport.innerHTML = '<div style="padding: 24px; color: var(--text-muted); font-family: var(--font-mono);">No timeline events to display.</div>';
      return;
    }

    // Group by process ID
    const processes = Object.create(null);
    let minTime = Infinity;
    let maxTime = -Infinity;

    txns.forEach(t => {
      if (!processes[t.process]) processes[t.process] = [];
      processes[t.process].push(t);
      if (t.startTime < minTime) minTime = t.startTime;
      if (t.endTime > maxTime) maxTime = t.endTime;
    });

    const timeSpan = Math.max(maxTime - minTime, 1);

    let rowsHtml = '';
    Object.keys(processes).sort((a,b) => parseInt(a)-parseInt(b)).forEach(pid => {
      const pTxns = processes[pid];
      let barsHtml = '';

      pTxns.forEach(t => {
        const leftPercent = Math.max(0, Math.min(95, ((t.startTime - minTime) / timeSpan) * 100));
        const widthPercent = Math.max(8, Math.min(100 - leftPercent, ((t.endTime - t.startTime) / timeSpan) * 100));
        const statusClass = t.outcome === 'ok' ? 'ok' : (t.outcome === 'fail' ? 'fail' : 'pending');

        const opsSummary = t.ops.map(o => `${o.op}(${o.key}${o.val ? `=${JSON.stringify(o.val)}` : ''})`).join('; ');

        barsHtml += `
          <div
            class="waterfall-txn-bar ${statusClass}"
            style="position: absolute; left: ${leftPercent}%; width: ${widthPercent}%;"
            title="Txn T${t.id} [Proc ${pid}] | t=${t.startTime}..${t.endTime} | ${opsSummary}"
          >
            <span style="font-weight: 700;">T${t.id}</span>
            <span style="color: var(--text-muted); font-size: 0.68rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${opsSummary}</span>
          </div>
        `;
      });

      rowsHtml += `
        <div class="waterfall-process-row">
          <div class="process-label-col">Process ${pid}</div>
          <div class="process-track">${barsHtml}</div>
        </div>
      `;
    });

    vizViewport.innerHTML = `
      <div class="waterfall-container">
        <div style="display: flex; justify-content: space-between; font-family: var(--font-mono); font-size: 0.72rem; color: var(--text-muted); margin-bottom: 16px; border-bottom: 1px solid var(--border-subtle); padding-bottom: 8px;">
          <span>t_start = ${minTime} ns</span>
          <span>Schematic timeline (short intervals widened for visibility)</span>
          <span>t_end = ${maxTime} ns (&Delta; = ${timeSpan} ns)</span>
        </div>
        ${rowsHtml}
      </div>
    `;
  }

  // 3. Verification Report View (Formal Adya Verdict & Anomaly Classes)
  function renderReportView() {
    const res = lastCheckResult;
    const isValid = res.valid;
    const inconclusive = res.status === "inconclusive";

    let html = `
      <div class="verdict-banner ${inconclusive ? 'inconclusive' : isValid ? 'valid' : 'invalid'}">
        <div class="verdict-main">
          <div class="verdict-icon">
            ${isValid ? icons.checkCircle : icons.alertTriangle}
          </div>
          <div>
            <div class="verdict-tag">${inconclusive ? 'INCONCLUSIVE' : isValid ? 'NO SUPPORTED ANOMALY DETECTED' : 'ISOLATION VIOLATIONS DETECTED'}</div>
            <div class="verdict-sub">
              ${inconclusive ? 'The trace is insufficient for a definitive verdict.' : isValid ? 'This verdict applies only to the supported checks on this observed trace.' : 'Review the engine-returned anomaly descriptions and witnesses.'}
            </div>
          </div>
        </div>
        <span class="anomaly-badge ${inconclusive ? 'badge-data' : isValid ? 'badge-clean' : 'badge-g0'}">
          ${inconclusive ? 'INSUFFICIENT EVIDENCE' : isValid ? 'TRACE CHECKED' : (res.anomalies ? `${res.anomalies.length} VIOLATION(S)` : 'INVALID')}
        </span>
      </div>

      <div class="summary-pills">
        <div class="sum-pill">Transactions: <span>${res.stats?.transactions ?? parsedTransactions.length}</span></div>
        <div class="sum-pill">Committed: <span style="color: var(--valid);">${res.stats?.ok ?? 0}</span></div>
        <div class="sum-pill">Aborted: <span style="color: var(--invalid);">${res.stats?.fail ?? 0}</span></div>
        <div class="sum-pill">Indeterminate: <span>${res.stats?.info ?? 0}</span></div>
        <div class="sum-pill">Distinct Keys: <span>${res.stats?.keys ?? 'N/A'}</span></div>
      </div>
    `;

    if (res.anomalies && res.anomalies.length > 0) {
      html += `<div style="padding: 16px 20px 8px; font-family: var(--font-mono); font-size: 0.78rem; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em;">Checker-returned anomaly evidence:</div>`;

      res.anomalies.forEach((a, idx) => {
        const typeStr = a.type || `Anomaly #${idx + 1}`;
        const badgeClass = getBadgeClass(typeStr);

        html += `
          <div class="anomaly-item">
            <div class="anomaly-item-header">
              <span class="anomaly-class-title">
                <span class="anomaly-badge ${badgeClass}">${escapeHtml(typeStr)}</span>
              </span>
              <span style="font-family: var(--font-mono); font-size: 0.72rem; color: var(--text-muted);">Engine finding</span>
            </div>
            <p class="anomaly-desc-text">${escapeHtml(a.description || 'Observed execution order violates serial dependency semantics.')}</p>
            ${a.cycle ? `
              <div style="font-family: var(--font-mono); font-size: 0.72rem; color: var(--text-muted); margin-bottom: 4px;">Returned Cycle Witness:</div>
              <div class="witness-block">${escapeHtml(Array.isArray(a.cycle) ? a.cycle.map(t => `T${t}`).join(' → ') : String(a.cycle))}</div>
            ` : ''}
            ${a.involved_txns ? `
              <div style="margin-top: 8px; font-family: var(--font-mono); font-size: 0.72rem; color: var(--text-muted);">
                Involved Transactions: <strong style="color: var(--text-primary);">${a.involved_txns.map(t => `T${t}`).join(', ')}</strong>
              </div>
            ` : ''}
          </div>
        `;
      });
    } else if (inconclusive) {
      html += '<p>Provide a complete history with known outcomes before drawing a conclusion.</p>';
    } else if (isValid) {
      html += `
        <div style="padding: 32px 24px; text-align: center; color: var(--text-secondary);">
          <div style="margin-bottom: 12px; color: var(--valid);">${icons.checkCircle}</div>
          <h3 style="font-size: 1.1rem; margin-bottom: 6px;">No supported anomaly detected</h3>
          <p style="font-size: 0.84rem; max-width: 440px; margin: 0 auto;">
            This does not certify serializability or prove the database bug-free.
          </p>
        </div>
      `;
    }

    vizViewport.innerHTML = html;
  }

  function getBadgeClass(typeStr) {
    if (typeStr.includes('G0')) return 'badge-g0';
    if (typeStr.includes('G1a')) return 'badge-g1a';
    if (typeStr.includes('G1b')) return 'badge-g1b';
    if (typeStr.includes('G1c')) return 'badge-g1c';
    return 'badge-data';
  }

  function generateMarkdownReport(res, txns) {
    let md = `# IsoCheck Trace Report\n\n`;
    md += `**Verdict:** ${res.status === 'inconclusive' ? 'INCONCLUSIVE' : res.valid ? 'NO SUPPORTED ANOMALY DETECTED' : 'VIOLATION DETECTED'}\n`;
    md += `**Transactions:** ${res.stats?.transactions ?? txns.length}\n`;
    md += `**Committed (ok):** ${res.stats?.ok ?? 0} | **Aborted (fail):** ${res.stats?.fail ?? 0} | **Indeterminate:** ${res.stats?.info ?? 0}\n\n`;

    if (res.anomalies && res.anomalies.length > 0) {
      md += `## Isolation Violations (${res.anomalies.length})\n\n`;
      res.anomalies.forEach((a, i) => {
        md += `### ${i + 1}. ${a.type || 'Anomaly'}\n`;
        md += `- **Description:** ${a.description || 'N/A'}\n`;
        if (a.cycle) {
          md += `- **Minimal Cycle Witness:** \`${Array.isArray(a.cycle) ? a.cycle.map(t => `T${t}`).join(' -> ') : JSON.stringify(a.cycle)}\`\n`;
        }
        if (a.involved_txns) {
          md += `- **Involved Transactions:** ${a.involved_txns.map(t => `T${t}`).join(', ')}\n`;
        }
        md += `\n`;
      });
    } else if (res.status === 'inconclusive') {
      md += `*Inconclusive: ${res.message}*\n`;
    } else {
      md += `*No supported anomaly detected in this observed trace; not a database certification.*\n`;
    }

    md += `\n---\n*Generated by IsoCheck C++20 / WebAssembly Engine*\n`;
    return md;
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // Return router cleanup function
  return () => {
    disposed = true; generation++;
    onStatusChange(null);
  };
}

const state = {
  datasets: [],
  currentFilename: null,
  rawDataset: null,
  lastResult: null,
  filter: "all",
};

const els = {
  datasetSelect: document.getElementById("datasetSelect"),
  capacityInput: document.getElementById("capacityInput"),
  runBtn: document.getElementById("runBtn"),
  resetBtn: document.getElementById("resetBtn"),
  benchmarkBtn: document.getElementById("benchmarkBtn"),
  runBenchBtn2: document.getElementById("runBenchBtn2"),
  statusBanner: document.getElementById("statusBanner"),

  kpiSelected: document.getElementById("kpiSelected"),
  kpiTotalParcels: document.getElementById("kpiTotalParcels"),
  kpiWeight: document.getElementById("kpiWeight"),
  weightBar: document.getElementById("weightBar"),
  kpiPriority: document.getElementById("kpiPriority"),
  kpiDistance: document.getElementById("kpiDistance"),
  kpiStops: document.getElementById("kpiStops"),
  kpiRuntime: document.getElementById("kpiRuntime"),
  kpiRuntimeSplit: document.getElementById("kpiRuntimeSplit"),

  parcelsTableBody: document.getElementById("parcelsTableBody"),
  parcelsTruncateNote: document.getElementById("parcelsTruncateNote"),
  selectedPills: document.getElementById("selectedPills"),
  addParcelForm: document.getElementById("addParcelForm"),
  newId: document.getElementById("newId"),
  newDest: document.getElementById("newDest"),
  newWeight: document.getElementById("newWeight"),
  newPriority: document.getElementById("newPriority"),
  newDeadline: document.getElementById("newDeadline"),

  graphSvg: document.getElementById("graphSvg"),
  graphFallback: document.getElementById("graphFallback"),
  routeSequence: document.getElementById("routeSequence"),
  routeLegs: document.getElementById("routeLegs"),
  depotDistances: document.getElementById("depotDistances"),

  dpTable: document.getElementById("dpTable"),
  dpMeta: document.getElementById("dpMeta"),

  benchEmpty: document.getElementById("benchEmpty"),
  benchResults: document.getElementById("benchResults"),
  benchTableBody: document.getElementById("benchTableBody"),
  liveBarChart: document.getElementById("liveBarChart"),
};

function esc(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showBanner(message, type = "info") {
  els.statusBanner.textContent = message;
  els.statusBanner.className = `status-banner ${type}`;
}

function clearBanner() {
  els.statusBanner.className = "status-banner hidden";
  els.statusBanner.textContent = "";
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function switchTab(tabName) {
  document.querySelectorAll(".tab").forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${tabName}`);
  });
}

async function init() {
  bindEvents();
  try {
    const data = await fetchJson("/api/datasets");
    state.datasets = data.datasets || [];
    if (!state.datasets.length) {
      showBanner("No JSON datasets found in datasets/ directory.", "error");
      return;
    }

    els.datasetSelect.innerHTML = state.datasets
      .map(
        (d) =>
          `<option value="${esc(d.filename)}">${esc(d.label)} (${d.parcels_count} parcels, ${d.nodes_count} nodes, ${d.vehicle_capacity}kg)</option>`
      )
      .join("");

    await selectDataset(state.datasets[0].filename);
  } catch (err) {
    showBanner(`Failed to initialize: ${err.message}`, "error");
  }
}

function bindEvents() {
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  document.querySelectorAll(".pill-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".pill-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.filter = btn.dataset.filter;
      if (state.lastResult) renderParcels(state.lastResult);
    });
  });

  els.datasetSelect.addEventListener("change", async (e) => {
    await selectDataset(e.target.value);
  });

  els.runBtn.addEventListener("click", () => runPlanner());
  els.resetBtn.addEventListener("click", () => selectDataset(state.currentFilename));
  els.benchmarkBtn.addEventListener("click", () => runBenchmarks(true));
  els.runBenchBtn2.addEventListener("click", () => runBenchmarks(false));

  els.addParcelForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.rawDataset) return;

    const parcel = {
      id: els.newId.value.trim(),
      destination: Number(els.newDest.value),
      weight: Number(els.newWeight.value),
      priority: Number(els.newPriority.value),
      deadline: Number(els.newDeadline.value),
    };

    state.rawDataset.parcels.push(parcel);
    els.newId.value = `P${state.rawDataset.parcels.length + 101}`;
    await runPlanner();
  });
}

async function selectDataset(filename) {
  clearBanner();
  state.currentFilename = filename;
  try {
    const raw = await fetchJson(`/api/dataset/${encodeURIComponent(filename)}`);
    state.rawDataset = raw;
    els.capacityInput.value = raw.vehicle_capacity;
    els.newId.value = `P${raw.parcels.length + 101}`;
    const maxNode = Math.max(1, Object.keys(raw.graph).length - 1);
    els.newDest.max = maxNode;
    if (Number(els.newDest.value) > maxNode) els.newDest.value = 1;
    await runPlanner();
  } catch (err) {
    showBanner(`Could not load dataset: ${err.message}`, "error");
  }
}

async function runPlanner() {
  if (!state.rawDataset) return;
  clearBanner();
  els.runBtn.disabled = true;
  els.runBtn.textContent = "Running...";

  try {
    const capacity = Number(els.capacityInput.value);
    state.rawDataset.vehicle_capacity = capacity;

    const result = await fetchJson("/api/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ custom_data: state.rawDataset }),
    });

    state.lastResult = result;
    renderAll(result);
  } catch (err) {
    showBanner(err.message, "error");
  } finally {
    els.runBtn.disabled = false;
    els.runBtn.textContent = "Run Planner";
  }
}

function renderAll(result) {
  renderKpis(result);
  renderParcels(result);
  renderSelectedPills(result);
  renderRouting(result);
  renderDpTable(result);
}

function renderKpis(result) {
  const s = result.summary;
  const t = result.timings_ms;

  els.kpiSelected.textContent = `${s.selected_count}`;
  els.kpiTotalParcels.textContent = `of ${s.total_parcels} total parcels`;

  els.kpiWeight.textContent = `${s.used_weight} / ${s.vehicle_capacity} kg`;
  const pct = s.vehicle_capacity > 0 ? Math.min(100, Math.round((s.used_weight / s.vehicle_capacity) * 100)) : 0;
  els.weightBar.style.width = `${pct}%`;

  els.kpiPriority.textContent = `${s.max_priority}`;
  els.kpiDistance.textContent = `${s.total_distance} km`;
  els.kpiStops.textContent = `${Math.max(0, s.route.length - 2)} unique stops`;

  els.kpiRuntime.textContent = `${t.total.toFixed(3)} ms`;
  els.kpiRuntimeSplit.textContent = `Sort ${t.merge_sort.toFixed(2)} | DP ${t.knapsack_dp.toFixed(2)} | Route ${t.routing.toFixed(2)}`;
}

function renderParcels(result) {
  const all = result.sorted_parcels;
  let filtered = all;
  if (state.filter === "selected") filtered = all.filter((p) => p.selected);
  if (state.filter === "skipped") filtered = all.filter((p) => !p.selected);

  const MAX_ROWS = 200;
  const visible = filtered.slice(0, MAX_ROWS);

  if (!visible.length) {
    els.parcelsTableBody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:#64748b;padding:24px;">No parcels match this filter.</td></tr>`;
  } else {
    els.parcelsTableBody.innerHTML = visible
      .map(
        (p, idx) => `
      <tr class="${p.selected ? "is-selected" : ""}">
        <td>${idx + 1}</td>
        <td><strong>${esc(p.id)}</strong></td>
        <td>Node ${p.destination}</td>
        <td>${p.weight} kg</td>
        <td>${p.priority}</td>
        <td>${p.deadline} h</td>
        <td><span class="badge ${p.selected ? "badge-packed" : "badge-skipped"}">${p.selected ? "Packed" : "Skipped"}</span></td>
        <td><button class="icon-del" data-pid="${esc(p.id)}" title="Remove parcel" type="button">&times;</button></td>
      </tr>`
      )
      .join("");

    els.parcelsTableBody.querySelectorAll(".icon-del").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const pid = btn.dataset.pid;
        const idx = state.rawDataset.parcels.findIndex((item) => item.id === pid);
        if (idx !== -1) {
          state.rawDataset.parcels.splice(idx, 1);
          await runPlanner();
        }
      });
    });
  }

  if (filtered.length > MAX_ROWS) {
    els.parcelsTruncateNote.textContent = `Showing top ${MAX_ROWS} of ${filtered.length} prioritized parcels for display performance.`;
    els.parcelsTruncateNote.classList.remove("hidden");
  } else {
    els.parcelsTruncateNote.classList.add("hidden");
  }
}

function renderSelectedPills(result) {
  const selected = result.selected_parcels;
  if (!selected.length) {
    els.selectedPills.innerHTML = `<p class="muted-note">No parcels fit within the current vehicle capacity.</p>`;
    return;
  }

  els.selectedPills.innerHTML = selected
    .map(
      (p) => `
    <div class="parcel-chip">
      <div>
        <strong>${esc(p.id)}</strong> &rarr; Node ${p.destination}
        <span style="color:#475569;font-size:0.8rem;">(Deadline ${p.deadline}h)</span>
      </div>
      <div>
        <span>${p.weight} kg</span> &bull; <strong>+${p.priority} pts</strong>
      </div>
    </div>`
    )
    .join("");
}

function renderRouting(result) {
  const { depot } = result.summary;
  const { route, legs, depot_distances, graph_rendered, graph } = result.routing;

  els.routeSequence.innerHTML = route
    .map((node, i) => {
      const isDepot = node === depot;
      const pill = `<span class="stop-pill ${isDepot ? "depot" : ""}">${isDepot ? `Depot (${node})` : `Node ${node}`}</span>`;
      return i < route.length - 1 ? `${pill}<span class="arrow">&rarr;</span>` : pill;
    })
    .join("");

  if (!legs.length) {
    els.routeLegs.innerHTML = `<p class="muted-note">No delivery stops selected; vehicle stays at Depot ${depot}.</p>`;
  } else {
    els.routeLegs.innerHTML = legs
      .map(
        (leg, i) => `
      <div class="leg-item">
        <div>
          <strong>Leg ${i + 1}:</strong> Node ${leg.from} &rarr; Node ${leg.to}
          <div class="leg-path">Shortest road path: ${leg.path.join(" &rarr; ")}</div>
        </div>
        <strong>${leg.distance} km</strong>
      </div>`
      )
      .join("");
  }

  const distEntries = Object.entries(depot_distances);
  const MAX_DIST_CHIPS = 30;
  els.depotDistances.innerHTML = distEntries
    .slice(0, MAX_DIST_CHIPS)
    .map(([node, dist]) => `<span class="dist-chip">Node ${esc(node)}: <strong>${dist === null ? "∞" : `${dist} km`}</strong></span>`)
    .join("");

  if (graph_rendered && graph) {
    els.graphSvg.classList.remove("hidden");
    els.graphFallback.classList.add("hidden");
    renderGraphSvg(graph, depot, route, legs);
  } else {
    els.graphSvg.classList.add("hidden");
    els.graphFallback.classList.remove("hidden");
    els.graphFallback.innerHTML = `
      <strong>Graph has ${result.summary.total_nodes} nodes</strong><br/>
      Visual SVG topology is displayed for graphs up to 60 nodes to keep the diagram readable.<br/>
      Use the <strong>Optimized Tour Sequence</strong> and <strong>Shortest Distances</strong> panels on the right to inspect the full route.`;
  }
}

function renderGraphSvg(graph, depot, route, legs) {
  const nodes = Object.keys(graph).map(Number).sort((a, b) => a - b);
  const n = nodes.length;
  const width = 640;
  const height = 400;
  const cx = width / 2;
  const cy = height / 2;
  const rx = Math.min(240, 120 + n * 7);
  const ry = Math.min(155, 90 + n * 4);

  const pos = {};
  nodes.forEach((nodeId, idx) => {
    const angle = (2 * Math.PI * idx) / n - Math.PI / 2;
    pos[nodeId] = {
      x: cx + rx * Math.cos(angle),
      y: cy + ry * Math.sin(angle),
    };
  });

  // Collect undirected edges
  const seen = new Set();
  const edges = [];
  for (const u of nodes) {
    for (const [v, w] of graph[String(u)] || []) {
      const key = u < v ? `${u}-${v}` : `${v}-${u}`;
      if (!seen.has(key)) {
        seen.add(key);
        edges.push({ u, v, w, key });
      }
    }
  }

  // Collect active road edges used along shortest-path legs
  const activeEdges = new Set();
  for (const leg of legs) {
    const p = leg.path || [];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i];
      const b = p[i + 1];
      activeEdges.add(a < b ? `${a}-${b}` : `${b}-${a}`);
    }
  }

  const stopSet = new Set(route);
  let svg = "";

  // Draw edges
  for (const e of edges) {
    const p1 = pos[e.u];
    const p2 = pos[e.v];
    const isActive = activeEdges.has(e.key);
    const mx = (p1.x + p2.x) / 2;
    const my = (p1.y + p2.y) / 2;

    svg += `<line x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}"
      stroke="${isActive ? "#f59e0b" : "#cbd5e1"}"
      stroke-width="${isActive ? 4 : 1.7}"
      stroke-opacity="${isActive ? 0.95 : 0.75}" />`;

    if (n <= 25) {
      svg += `<rect x="${(mx - 10).toFixed(1)}" y="${(my - 8).toFixed(1)}" width="20" height="16" rx="4" fill="#ffffff" stroke="${isActive ? "#f59e0b" : "#e2e8f0"}" />`;
      svg += `<text x="${mx.toFixed(1)}" y="${(my + 3.5).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="700" fill="${isActive ? "#b45309" : "#64748b"}">${e.w}</text>`;
    }
  }

  // Draw nodes
  const radius = n <= 12 ? 19 : n <= 25 ? 14 : 10;
  for (const nodeId of nodes) {
    const p = pos[nodeId];
    const isDepot = nodeId === depot;
    const isStop = stopSet.has(nodeId);

    const fill = isDepot ? "#4f46e5" : isStop ? "#059669" : "#ffffff";
    const stroke = isDepot ? "#312e81" : isStop ? "#065f46" : "#64748b";
    const textFill = isDepot || isStop ? "#ffffff" : "#0f172a";

    svg += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${radius}" fill="${fill}" stroke="${stroke}" stroke-width="2.5" />`;
    svg += `<text x="${p.x.toFixed(1)}" y="${(p.y + 4).toFixed(1)}" text-anchor="middle" font-size="${n <= 25 ? 11 : 9}" font-weight="700" fill="${textFill}">${nodeId}</text>`;
  }

  els.graphSvg.innerHTML = svg;
}

function renderDpTable(result) {
  const { matrix, total_rows, total_cols, row_labels } = result.dp_preview;
  if (!matrix.length) {
    els.dpTable.innerHTML = "";
    return;
  }

  const colsShown = matrix[0].length;
  const rowsShown = matrix.length;

  els.dpMeta.innerHTML = `Showing <strong>${rowsShown - 1}</strong> of ${total_rows - 1} parcels &times; capacities <strong>0..${colsShown - 1}</strong> (of ${total_cols - 1} kg). Highlighted cells mark priority improvements over the previous row.`;

  let head = `<thead><tr><th>Parcel \\ Capacity (w)</th>`;
  for (let w = 0; w < colsShown; w++) {
    head += `<th>${w}</th>`;
  }
  head += `</tr></thead>`;

  let body = "<tbody>";
  for (let r = 0; r < rowsShown; r++) {
    body += `<tr><td class="row-label">${esc(row_labels[r] || `Row ${r}`)}</td>`;
    for (let c = 0; c < colsShown; c++) {
      const val = matrix[r][c];
      const changed = r > 0 && val !== matrix[r - 1][c];
      const isFinalPreview = r === total_rows - 1 && c === total_cols - 1;
      const cls = isFinalPreview ? "cell-optimal" : changed ? "cell-changed" : "";
      body += `<td class="${cls}">${val}</td>`;
    }
    body += `</tr>`;
  }
  body += "</tbody>";

  els.dpTable.innerHTML = head + body;
}

async function runBenchmarks(switchToTab) {
  if (switchToTab) switchTab("benchmarks");
  els.benchmarkBtn.disabled = true;
  els.runBenchBtn2.disabled = true;
  els.benchmarkBtn.textContent = "Benchmarking...";

  try {
    const data = await fetchJson("/api/benchmark");
    const rows = data.benchmarks || [];
    els.benchEmpty.classList.add("hidden");
    els.benchResults.classList.remove("hidden");

    els.benchTableBody.innerHTML = rows
      .map(
        (r) => `
      <tr>
        <td><strong>${esc(r.label)}</strong></td>
        <td>${r.parcels}</td>
        <td>${r.nodes}</td>
        <td>${r.capacity} kg</td>
        <td>${r.timings_ms.merge_sort.toFixed(4)}</td>
        <td>${r.timings_ms.knapsack_dp.toFixed(4)}</td>
        <td>${r.timings_ms.routing.toFixed(4)}</td>
        <td><strong>${r.timings_ms.total.toFixed(4)}</strong></td>
        <td>${r.total_distance} km</td>
      </tr>`
      )
      .join("");

    const maxTotal = Math.max(...rows.map((r) => r.timings_ms.total), 0.001);
    els.liveBarChart.innerHTML =
      rows
        .map((r) => {
          const t = r.timings_ms;
          const wSort = (t.merge_sort / maxTotal) * 100;
          const wDp = (t.knapsack_dp / maxTotal) * 100;
          const wRoute = (t.routing / maxTotal) * 100;
          return `
        <div>
          <div class="bar-group-label">
            <span>${esc(r.label)} (${r.parcels} parcels)</span>
            <span>${t.total.toFixed(3)} ms</span>
          </div>
          <div class="stacked-bar" title="Sort: ${t.merge_sort}ms | DP: ${t.knapsack_dp}ms | Route: ${t.routing}ms">
            <div class="seg-sort" style="width:${wSort.toFixed(2)}%"></div>
            <div class="seg-dp" style="width:${wDp.toFixed(2)}%"></div>
            <div class="seg-route" style="width:${wRoute.toFixed(2)}%"></div>
          </div>
        </div>`;
        })
        .join("") +
      `<div class="bar-legend">
        <span><i class="dot" style="background:#6366f1"></i> Merge Sort</span>
        <span><i class="dot" style="background:#10b981"></i> 0/1 Knapsack DP</span>
        <span><i class="dot" style="background:#f59e0b"></i> Dijkstra + NN-TSP</span>
      </div>`;
  } catch (err) {
    showBanner(`Benchmark failed: ${err.message}`, "error");
  } finally {
    els.benchmarkBtn.disabled = false;
    els.runBenchBtn2.disabled = false;
    els.benchmarkBtn.textContent = "Run Benchmarks";
  }
}

init();

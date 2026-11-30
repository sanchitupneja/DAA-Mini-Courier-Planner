import heapq
import json
import os
import time
from flask import Flask, jsonify, request, send_from_directory

from graph_routing import plan_delivery_route
from knapsack import solve_knapsack
from sorting import merge_sort_parcels

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FRONTEND_DIR = os.path.join(BASE_DIR, "frontend")
DATASETS_DIR = os.path.join(BASE_DIR, "datasets")
CHARTS_DIR = os.path.join(BASE_DIR, "charts")

app = Flask(__name__)


def _dijkstra_with_path(graph, start):
    """Compute shortest distances and predecessor map for path reconstruction."""
    distances = {node: float("inf") for node in graph}
    prev = {node: None for node in graph}
    distances[start] = 0
    pq = [(0, start)]

    while pq:
        current_dist, u = heapq.heappop(pq)
        if current_dist > distances[u]:
            continue
        for v, weight in graph[u]:
            distance = current_dist + weight
            if distance < distances[v]:
                distances[v] = distance
                prev[v] = u
                heapq.heappush(pq, (distance, v))
    return distances, prev


def _reconstruct_path(prev, start, end):
    path = []
    cur = end
    while cur is not None:
        path.append(cur)
        if cur == start:
            break
        cur = prev[cur]
    path.reverse()
    return path if path and path[0] == start else []


def list_datasets():
    if not os.path.isdir(DATASETS_DIR):
        return []
    items = []
    order = {"small_dataset.json": 0, "medium_dataset.json": 1, "large_dataset.json": 2, "xl_dataset.json": 3}
    files = sorted(
        [f for f in os.listdir(DATASETS_DIR) if f.endswith(".json")],
        key=lambda name: (order.get(name, 99), name),
    )
    for fname in files:
        fpath = os.path.join(DATASETS_DIR, fname)
        try:
            with open(fpath, "r", encoding="utf-8") as f:
                data = json.load(f)
            items.append({
                "filename": fname,
                "label": fname.replace("_dataset.json", "").replace(".json", "").upper(),
                "parcels_count": len(data.get("parcels", [])),
                "nodes_count": len(data.get("graph", {})),
                "vehicle_capacity": data.get("vehicle_capacity", 0),
                "depot": data.get("depot", 0),
            })
        except Exception:
            continue
    return items


def load_dataset(filename):
    safe_name = os.path.basename(filename)
    fpath = os.path.join(DATASETS_DIR, safe_name)
    if not os.path.isfile(fpath):
        raise FileNotFoundError(f"Dataset '{safe_name}' not found.")
    with open(fpath, "r", encoding="utf-8") as f:
        return json.load(f)


def execute_pipeline(data, max_dp_rows=12, max_dp_cols=20):
    capacity = int(data["vehicle_capacity"])
    if capacity < 0:
        raise ValueError("Vehicle capacity must be >= 0.")
    depot = int(data.get("depot", 0))
    parcels = data["parcels"]
    graph = {int(k): v for k, v in data["graph"].items()}

    if depot not in graph:
        raise ValueError(f"Depot node {depot} does not exist in the graph.")
    for p in parcels:
        if int(p["destination"]) not in graph:
            raise ValueError(f"Parcel {p.get('id', '?')} destination Node {p['destination']} is not in the graph.")
        if int(p["weight"]) < 0:
            raise ValueError(f"Parcel {p.get('id', '?')} weight must be >= 0.")

    # Phase 2A: Merge Sort
    t0 = time.perf_counter()
    sorted_parcels = merge_sort_parcels(parcels)
    t_sort = (time.perf_counter() - t0) * 1000

    # Phase 2B: 0/1 Knapsack DP
    t0 = time.perf_counter()
    max_priority, selected_parcels, dp_table = solve_knapsack(sorted_parcels, capacity)
    t_dp = (time.perf_counter() - t0) * 1000

    selected_obj_ids = {id(p) for p in selected_parcels}
    total_weight = sum(p["weight"] for p in selected_parcels)

    # Phase 3: Dijkstra + Nearest-Neighbor TSP
    target_nodes = [int(p["destination"]) for p in selected_parcels]
    t0 = time.perf_counter()
    route, total_distance, shortest_paths = plan_delivery_route(graph, depot, target_nodes)
    t_route = (time.perf_counter() - t0) * 1000

    route_legs = []
    if len(route) >= 2:
        prev_cache = {}
        for idx in range(len(route) - 1):
            u, v = route[idx], route[idx + 1]
            if u not in prev_cache:
                prev_cache[u] = _dijkstra_with_path(graph, u)
            dists, prev = prev_cache[u]
            road_path = _reconstruct_path(prev, u, v)
            route_legs.append({
                "from": u,
                "to": v,
                "distance": dists[v],
                "path": road_path,
            })

    dp_rows = min(len(dp_table), max_dp_rows + 1)
    dp_cols = min(capacity + 1, max_dp_cols + 1)
    dp_preview = [row[:dp_cols] for row in dp_table[:dp_rows]]

    depot_distances = {
        str(k): (None if v == float("inf") else v)
        for k, v in sorted(shortest_paths.get(depot, {}).items())
    }

    include_graph = len(graph) <= 60
    graph_payload = data["graph"] if include_graph else None

    return {
        "summary": {
            "total_parcels": len(parcels),
            "selected_count": len(selected_parcels),
            "total_nodes": len(graph),
            "vehicle_capacity": capacity,
            "used_weight": total_weight,
            "max_priority": max_priority,
            "depot": depot,
            "total_distance": total_distance,
            "route": route,
        },
        "timings_ms": {
            "merge_sort": round(t_sort, 4),
            "knapsack_dp": round(t_dp, 4),
            "routing": round(t_route, 4),
            "total": round(t_sort + t_dp + t_route, 4),
        },
        "sorted_parcels": [
            {**p, "selected": id(p) in selected_obj_ids}
            for p in sorted_parcels
        ],
        "selected_parcels": selected_parcels,
        "dp_preview": {
            "matrix": dp_preview,
            "total_rows": len(dp_table),
            "total_cols": capacity + 1,
            "row_labels": ["0 (Empty)"] + [
                f"{p['id']} (w={p['weight']}, p={p['priority']})"
                for p in sorted_parcels[: dp_rows - 1]
            ],
        },
        "routing": {
            "route": route,
            "legs": route_legs,
            "depot_distances": depot_distances,
            "graph_rendered": include_graph,
            "graph": graph_payload,
        },
    }


def run_all_benchmarks():
    results = []
    for meta in list_datasets():
        data = load_dataset(meta["filename"])
        out = execute_pipeline(data, max_dp_rows=0, max_dp_cols=0)
        results.append({
            "filename": meta["filename"],
            "label": meta["label"],
            "parcels": meta["parcels_count"],
            "nodes": meta["nodes_count"],
            "capacity": meta["vehicle_capacity"],
            "selected_count": out["summary"]["selected_count"],
            "max_priority": out["summary"]["max_priority"],
            "total_distance": out["summary"]["total_distance"],
            "timings_ms": out["timings_ms"],
        })
    return results


@app.get("/")
def serve_index():
    return send_from_directory(FRONTEND_DIR, "index.html")


@app.get("/style.css")
def serve_css():
    return send_from_directory(FRONTEND_DIR, "style.css")


@app.get("/script.js")
def serve_js():
    return send_from_directory(FRONTEND_DIR, "script.js")


@app.get("/charts/<path:filename>")
def serve_chart(filename):
    return send_from_directory(CHARTS_DIR, os.path.basename(filename))


@app.get("/api/datasets")
def api_datasets():
    return jsonify({"datasets": list_datasets()})


@app.get("/api/dataset/<path:filename>")
def api_dataset(filename):
    try:
        return jsonify(load_dataset(filename))
    except FileNotFoundError as exc:
        return jsonify({"error": str(exc)}), 404


@app.get("/api/benchmark")
def api_benchmark():
    try:
        return jsonify({"benchmarks": run_all_benchmarks()})
    except Exception as exc:
        return jsonify({"error": str(exc)}), 500


@app.post("/api/run")
def api_run():
    try:
        body = request.get_json(silent=True) or {}
        if "dataset" in body and "custom_data" not in body:
            data = load_dataset(body["dataset"])
            if "vehicle_capacity" in body and body["vehicle_capacity"] is not None:
                data["vehicle_capacity"] = int(body["vehicle_capacity"])
            if "parcels" in body and isinstance(body["parcels"], list):
                data["parcels"] = body["parcels"]
        elif "custom_data" in body:
            data = body["custom_data"]
        else:
            return jsonify({"error": "Provide 'dataset' or 'custom_data'."}), 400

        return jsonify(execute_pipeline(data))
    except ValueError as exc:
        return jsonify({"error": f"Invalid input: {exc}"}), 400
    except FileNotFoundError as exc:
        return jsonify({"error": str(exc)}), 404
    except Exception as exc:
        return jsonify({"error": str(exc)}), 500


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8000"))
    host = "0.0.0.0" if os.environ.get("PORT") else "127.0.0.1"
    app.run(host=host, port=port)

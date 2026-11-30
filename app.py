import heapq
import json
import mimetypes
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

from graph_routing import plan_delivery_route
from knapsack import solve_knapsack
from sorting import merge_sort_parcels

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FRONTEND_DIR = os.path.join(BASE_DIR, "frontend")
DATASETS_DIR = os.path.join(BASE_DIR, "datasets")
CHARTS_DIR = os.path.join(BASE_DIR, "charts")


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

    # Build leg-by-leg shortest path breakdown for clear visualization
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

    # Prepare DP preview slice so large datasets stay fast over JSON
    dp_rows = min(len(dp_table), max_dp_rows + 1)
    dp_cols = min(capacity + 1, max_dp_cols + 1)
    dp_preview = [row[:dp_cols] for row in dp_table[:dp_rows]]

    depot_distances = {
        str(k): (None if v == float("inf") else v)
        for k, v in sorted(shortest_paths.get(depot, {}).items())
    }

    # Include graph payload only when reasonably sized for browser SVG rendering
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


class CourierHandler(BaseHTTPRequestHandler):
    def _send_json(self, payload, status=200):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, file_path):
        if not os.path.isfile(file_path):
            self.send_error(404, "File not found")
            return
        mime, _ = mimetypes.guess_type(file_path)
        with open(file_path, "rb") as f:
            content = f.read()
        self.send_response(200)
        self.send_header("Content-Type", mime or "application/octet-stream")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def log_message(self, format, *args):
        # Keep terminal clean
        pass

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/datasets":
            return self._send_json({"datasets": list_datasets()})

        if path.startswith("/api/dataset/"):
            fname = path.split("/api/dataset/", 1)[1]
            try:
                data = load_dataset(fname)
                return self._send_json(data)
            except FileNotFoundError as exc:
                return self._send_json({"error": str(exc)}, status=404)

        if path == "/api/benchmark":
            try:
                return self._send_json({"benchmarks": run_all_benchmarks()})
            except Exception as exc:
                return self._send_json({"error": str(exc)}, status=500)

        if path.startswith("/charts/"):
            rel = os.path.basename(path)
            return self._send_file(os.path.join(CHARTS_DIR, rel))

        # Static frontend files
        if path == "/" or path == "":
            return self._send_file(os.path.join(FRONTEND_DIR, "index.html"))

        rel_path = path.lstrip("/")
        safe_path = os.path.normpath(os.path.join(FRONTEND_DIR, rel_path))
        if not safe_path.startswith(FRONTEND_DIR):
            self.send_error(403, "Forbidden")
            return
        return self._send_file(safe_path)

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path != "/api/run":
            return self._send_json({"error": "Unknown endpoint"}, status=404)

        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length).decode("utf-8")
            body = json.loads(raw) if raw else {}

            if "dataset" in body and "custom_data" not in body:
                data = load_dataset(body["dataset"])
                if "vehicle_capacity" in body and body["vehicle_capacity"] is not None:
                    data["vehicle_capacity"] = int(body["vehicle_capacity"])
                if "parcels" in body and isinstance(body["parcels"], list):
                    data["parcels"] = body["parcels"]
            elif "custom_data" in body:
                data = body["custom_data"]
            else:
                return self._send_json({"error": "Provide 'dataset' or 'custom_data'."}, status=400)

            result = execute_pipeline(data)
            return self._send_json(result)
        except ValueError as exc:
            return self._send_json({"error": f"Invalid input: {exc}"}, status=400)
        except FileNotFoundError as exc:
            return self._send_json({"error": str(exc)}, status=404)
        except Exception as exc:
            return self._send_json({"error": str(exc)}, status=500)


def main():
    port = int(os.environ.get("PORT", "8000"))
    host = "0.0.0.0" if os.environ.get("PORT") else "127.0.0.1"
    server = ThreadingHTTPServer((host, port), CourierHandler)
    print(f"Mini-Courier Planner frontend running at http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server.")
        server.server_close()


if __name__ == "__main__":
    main()

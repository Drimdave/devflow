import { InvalidGraph, type Graph } from "./graph";

type Point = { x: number; y: number };

// Match WorkflowCanvas defaults. Reserve a full grid cell per step, including
// old steps whose positions the editor supplies only at render time.
function origin(node: Graph["nodes"][number], index: number): Point {
    return node.position ?? { x: 250, y: 50 + index * 200 };
}

export function placeNewSteps(graph: Graph, base?: Graph) {
    const fixed = new Set(base?.nodes.map(n => n.id));
    const occupied: Point[] = [];
    graph.nodes.forEach((node, index) => {
        if (fixed.has(node.id)) occupied.push(origin(node, index));
    });
    const free = (p: Point) => !occupied.some(q =>
        Math.abs(p.x - q.x) < 330 && Math.abs(p.y - q.y) < 170);
    graph.nodes.forEach((node, index) => {
        if (fixed.has(node.id)) return;
        const start = origin(node, index);
        let p = start;
        // Start on the nearest adjacent column and retain the proposed row.
        // A bounded search also handles unreasonable model coordinates safely.
        for (let i = 1; !free(p); i++) {
            if (i > occupied.length * 2 + 1) throw new InvalidGraph("Use reasonable, distinct canvas positions");
            p = { x: start.x + Math.ceil(i / 2) * (i % 2 ? 330 : -330), y: start.y };
        }
        if (p !== start) node.position = p;
        occupied.push(p);
    });
}

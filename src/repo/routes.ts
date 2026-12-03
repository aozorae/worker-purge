import type { Route } from "../types.js";

function rowToRoute(r: any): Route {
  return { id: r.id, modelPattern: r.model_pattern, upstreamId: r.upstream_id, priority: r.priority ?? 0, enabled: !!r.enabled };
}

export async function listRoutes(db: D1Database): Promise<Route[]> {
  const res = await db.prepare("SELECT * FROM routes ORDER BY priority DESC, model_pattern ASC").all();
  return (res.results ?? []).map(rowToRoute);
}

export async function createRoute(db: D1Database, rt: Route): Promise<void> {
  await db.prepare("INSERT INTO routes (id, model_pattern, upstream_id, priority, enabled) VALUES (?, ?, ?, ?, ?)").bind(rt.id, rt.modelPattern, rt.upstreamId, rt.priority, rt.enabled ? 1 : 0).run();
}

export async function updateRoute(db: D1Database, rt: Route): Promise<void> {
  await db.prepare("UPDATE routes SET model_pattern=?, upstream_id=?, priority=?, enabled=? WHERE id=?").bind(rt.modelPattern, rt.upstreamId, rt.priority, rt.enabled ? 1 : 0, rt.id).run();
}

export async function deleteRoute(db: D1Database, id: string): Promise<void> {
  await db.prepare("DELETE FROM routes WHERE id = ?").bind(id).run();
}

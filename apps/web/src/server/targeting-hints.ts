import type { Clause } from '@x1991/toggle-engine';
import { COMMON_ATTRIBUTES } from '../lib/flag-describe.ts';
import { query } from './db.ts';

export interface TargetingHints {
  /** Attribute names already used in this project's rules and segments, then common ones. */
  attributes: string[];
  /** Segments per environment key, for the segment picker and the copy check. */
  segments: Record<string, Array<{ key: string; name: string }>>;
}

const MAX_ATTRIBUTES = 60;

export async function targetingHints(projectId: string, orgId: string): Promise<TargetingHints> {
  const [ruleRows, segmentRows] = await Promise.all([
    query<{ rules: Array<{ clauses?: Clause[] }> }>(
      `SELECT fc.rules
         FROM toggle.flag_configs fc
         JOIN toggle.flags f ON f.id = fc.flag_id
        WHERE f.project_id = $1 AND fc.org_id = $2 AND f.archived_at IS NULL`,
      [projectId, orgId],
    ),
    query<{ env_key: string; key: string; name: string; rules: Array<{ clauses?: Clause[] }> }>(
      `SELECT e.key AS env_key, s.key, s.name, s.rules
         FROM toggle.segments s
         JOIN toggle.environments e ON e.id = s.environment_id
        WHERE e.project_id = $1 AND s.org_id = $2
        ORDER BY e.sort_order ASC, s.key ASC`,
      [projectId, orgId],
    ),
  ]);

  const counts = new Map<string, number>();
  const note = (rules: Array<{ clauses?: Clause[] }> | null) => {
    for (const rule of rules ?? []) {
      for (const clause of rule.clauses ?? []) {
        const name = typeof clause.attribute === 'string' ? clause.attribute.trim() : '';
        if (!name || clause.operator === 'segment_match' || clause.operator === 'not_segment_match') continue;
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
  };
  for (const row of ruleRows) note(row.rules);
  for (const row of segmentRows) note(row.rules);

  const used = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name);
  const attributes = [...used, ...COMMON_ATTRIBUTES.filter((a) => !counts.has(a))].slice(0, MAX_ATTRIBUTES);

  const segments: TargetingHints['segments'] = {};
  for (const row of segmentRows) {
    (segments[row.env_key] ??= []).push({ key: row.key, name: row.name });
  }
  return { attributes, segments };
}

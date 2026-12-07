'use client';

import { useId } from 'react';
import Link from 'next/link';
import { ArrowDown, ArrowUp, Trash2, X } from 'lucide-react';
import { Button, Input, Select } from '@x1991/ui';
import { parseSemver, type Clause, type JsonValue, type Operator, type TargetingRule, type Variation } from '@x1991/toggle-engine';
import {
  NUMBER_OPERATORS,
  OPERATOR_GROUPS,
  OPERATOR_LABELS,
  SEGMENT_OPERATORS,
  VERSION_OPERATORS,
  ruleName,
} from '@/lib/flag-describe';
import { ChipInput } from './chip-input';
import { ServeEditor } from './serve-editor';

export interface SegmentOption {
  key: string;
  name: string;
}

const iconButton =
  'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--x-radius)] text-fg-2 hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-35';

/** Values typed as text become the JSON the engine compares against. */
function toJsonValue(raw: string, operator: Operator): JsonValue {
  if (NUMBER_OPERATORS.has(operator)) return Number(raw);
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return raw;
}

function validateValue(raw: string, operator: Operator): string | null {
  if (NUMBER_OPERATORS.has(operator)) {
    return raw.trim() !== '' && Number.isFinite(Number(raw)) ? null : `“${raw}” isn’t a number. Enter one like 10 or 2.5.`;
  }
  if (VERSION_OPERATORS.has(operator)) {
    return parseSemver(raw) ? null : `“${raw}” isn’t a version. Use major.minor.patch, like 2.4.0.`;
  }
  return null;
}

/** Keeps values that still make sense when the operator changes, converting where needed. */
function convertValues(values: JsonValue[], from: Operator, to: Operator): JsonValue[] {
  if (to === 'exists') return [];
  if (SEGMENT_OPERATORS.has(to) !== SEGMENT_OPERATORS.has(from)) return [];
  return values
    .map((v) => String(v))
    .filter((s) => validateValue(s, to) === null)
    .map((s) => toJsonValue(s, to));
}

/** What still needs filling in before a clause can be saved, if anything. */
export function clauseProblem(clause: Clause): string | null {
  const segment = SEGMENT_OPERATORS.has(clause.operator);
  if (!segment && !clause.attribute.trim()) return 'Pick an attribute';
  if (clause.operator !== 'exists' && clause.values.length === 0) {
    return segment ? 'Pick a segment' : 'Add at least one value';
  }
  return null;
}

/** The first thing that would stop these rules saving, phrased for a person. */
export function firstRuleProblem(rules: TargetingRule[]): string | null {
  for (const [i, rule] of rules.entries()) {
    for (const clause of rule.clauses) {
      const problem = clauseProblem(clause);
      if (problem) return `${ruleName(rule, i)}: ${problem.toLowerCase()}.`;
    }
  }
  return null;
}

function ClauseRow({
  clause,
  first,
  onChange,
  onRemove,
  canRemove,
  disabled,
  attributesListId,
  segments,
  envName,
  segmentsHref,
  ruleLabel,
}: {
  clause: Clause;
  first: boolean;
  onChange: (next: Clause) => void;
  onRemove: () => void;
  canRemove: boolean;
  disabled: boolean;
  attributesListId: string;
  segments: SegmentOption[];
  envName: string;
  segmentsHref: string;
  ruleLabel: string;
}) {
  const isSegment = SEGMENT_OPERATORS.has(clause.operator);
  const problem = clauseProblem(clause);
  const segmentName = (key: string) => segments.find((s) => s.key === key)?.name ?? `${key} (not in ${envName})`;
  const values = clause.values.map((v) => String(v));
  const where = `${ruleLabel}, ${first ? 'first' : 'next'} condition`;

  return (
    <div className="flex items-start gap-2">
      <span className="w-7 shrink-0 pt-[7px] text-xs font-medium text-fg-3">{first ? 'If' : 'and'}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-start gap-2">
        {isSegment ? (
          <span className="flex h-8 items-center text-sm text-fg-2">the user</span>
        ) : (
          <Input
            aria-label={`${where}: attribute`}
            list={attributesListId}
            placeholder="attribute, like plan"
            disabled={disabled}
            value={clause.attribute}
            autoComplete="off"
            spellCheck={false}
            className="min-w-[7rem] flex-1 basis-[7rem]"
            onChange={(e) => onChange({ ...clause, attribute: e.target.value })}
          />
        )}
        <div className="min-w-[9.5rem] flex-1 basis-[9.5rem]">
          <Select
            aria-label={`${where}: comparison`}
            disabled={disabled}
            value={clause.operator}
            onChange={(e) => {
              const operator = e.target.value as Operator;
              onChange({
                ...clause,
                operator,
                attribute: SEGMENT_OPERATORS.has(operator) ? '' : clause.attribute,
                values: convertValues(clause.values, clause.operator, operator),
              });
            }}
          >
            {OPERATOR_GROUPS.map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.operators.map((op) => (
                  <option key={op} value={op}>
                    {OPERATOR_LABELS[op]}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
        </div>
        {clause.operator === 'exists' ? null : isSegment ? (
          <div className="min-w-[12rem] flex-[2] basis-[12rem] space-y-1.5">
            {values.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {values.map((key) => (
                  <span
                    key={key}
                    title={key}
                    className="inline-flex h-[22px] max-w-full items-center gap-0.5 rounded-[var(--x-radius-sm)] border border-line bg-surface pl-1.5 text-xs text-fg"
                  >
                    <span className="truncate">{segmentName(key)}</span>
                    {disabled ? <span className="w-1" /> : (
                      <button
                        type="button"
                        onClick={() => onChange({ ...clause, values: clause.values.filter((v) => v !== key) })}
                        aria-label={`Remove segment ${segmentName(key)}`}
                        className="inline-flex h-[20px] w-[20px] items-center justify-center rounded-[var(--x-radius-sm)] text-fg-3 hover:bg-hover hover:text-fg"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    )}
                  </span>
                ))}
              </div>
            ) : null}
            {segments.length === 0 ? (
              <p className="text-xs text-fg-2">
                {envName} has no segments yet.{' '}
                <Link href={segmentsHref} className="text-fg underline underline-offset-2">
                  Create one
                </Link>
              </p>
            ) : (
              <Select
                aria-label={`${where}: add a segment`}
                disabled={disabled || segments.every((s) => values.includes(s.key))}
                value=""
                onChange={(e) => {
                  if (e.target.value) onChange({ ...clause, values: [...clause.values, e.target.value] });
                }}
              >
                <option value="">{values.length > 0 ? 'Or also in…' : 'Choose a segment'}</option>
                {segments
                  .filter((s) => !values.includes(s.key))
                  .map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.name}
                    </option>
                  ))}
              </Select>
            )}
          </div>
        ) : (
          <ChipInput
            className="min-w-[12rem] flex-[2] basis-[12rem]"
            label={`${where}: values`}
            values={values}
            disabled={disabled}
            inputMode={NUMBER_OPERATORS.has(clause.operator) ? 'decimal' : 'text'}
            placeholder={
              NUMBER_OPERATORS.has(clause.operator)
                ? 'a number, like 10'
                : VERSION_OPERATORS.has(clause.operator)
                  ? 'a version, like 2.4.0'
                  : 'a value, then Enter'
            }
            validate={(raw) => validateValue(raw, clause.operator)}
            onChange={(next) => onChange({ ...clause, values: next.map((s) => toJsonValue(s, clause.operator)) })}
          />
        )}
        {problem && !disabled ? <p className="basis-full text-xs text-fg-3">{problem}</p> : null}
      </div>
      <button
        type="button"
        className={iconButton}
        disabled={disabled || !canRemove}
        onClick={onRemove}
        aria-label={`Remove this condition from ${ruleLabel}`}
        title={canRemove ? 'Remove condition' : 'A rule needs at least one condition'}
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

export function RulesEditor({
  rules,
  onChange,
  variations,
  disabled,
  attributes,
  segments,
  envName,
  segmentsHref,
}: {
  rules: TargetingRule[];
  onChange: (next: TargetingRule[]) => void;
  variations: Variation[];
  disabled: boolean;
  attributes: string[];
  segments: SegmentOption[];
  envName: string;
  segmentsHref: string;
}) {
  const listId = `attrs-${useId().replace(/:/g, '')}`;

  const update = (index: number, fn: (rule: TargetingRule) => TargetingRule) =>
    onChange(rules.map((r, i) => (i === index ? fn(r) : r)));

  const move = (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= rules.length) return;
    const next = [...rules];
    [next[index], next[target]] = [next[target]!, next[index]!];
    onChange(next);
    const id = rules[index]!.id;
    // Keep keyboard focus on the moved rule's control (or its sibling once it reaches an end).
    requestAnimationFrame(() => {
      const edge = target === 0 || target === rules.length - 1;
      const want = edge ? (dir === -1 ? 'down' : 'up') : dir === -1 ? 'up' : 'down';
      document.querySelector<HTMLButtonElement>(`[data-move="${CSS.escape(id)}:${want}"]`)?.focus();
    });
  };

  return (
    <div className="space-y-3">
      <datalist id={listId}>
        {attributes.map((a) => (
          <option key={a} value={a} />
        ))}
      </datalist>
      {rules.map((rule, rIdx) => {
        const label = ruleName(rule, rIdx);
        return (
          <section
            key={rule.id}
            aria-label={label}
            className="rounded-[var(--x-radius)] border border-line bg-surface p-3"
          >
            <div className="flex items-center gap-1">
              <span className="w-7 shrink-0 font-mono text-2xs text-fg-3 tabular" aria-hidden="true">
                {rIdx + 1}.
              </span>
              <input
                aria-label={`Name for rule ${rIdx + 1}`}
                placeholder={`Rule ${rIdx + 1} · name it, like “Pro accounts”`}
                maxLength={240}
                disabled={disabled}
                value={rule.description ?? ''}
                className="h-7 min-w-0 flex-1 rounded-[var(--x-radius)] border border-transparent bg-transparent px-1.5 text-sm font-medium text-fg placeholder:font-normal placeholder:text-fg-3 hover:border-line-strong focus:border-accent focus:bg-raised focus:shadow-[0_0_0_3px_var(--x-selected)] focus:outline-none disabled:cursor-not-allowed disabled:hover:border-transparent"
                onChange={(e) => update(rIdx, (r) => ({ ...r, description: e.target.value }))}
              />
              <button
                type="button"
                className={iconButton}
                data-move={`${rule.id}:up`}
                disabled={disabled || rIdx === 0}
                onClick={() => move(rIdx, -1)}
                aria-label={`Move ${label} up`}
                title="Move up (checked earlier)"
              >
                <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                className={iconButton}
                data-move={`${rule.id}:down`}
                disabled={disabled || rIdx === rules.length - 1}
                onClick={() => move(rIdx, 1)}
                aria-label={`Move ${label} down`}
                title="Move down (checked later)"
              >
                <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                className={iconButton}
                disabled={disabled}
                onClick={() => onChange(rules.filter((_, i) => i !== rIdx))}
                aria-label={`Delete ${label}`}
                title="Delete rule"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-2.5 space-y-2">
              {rule.clauses.map((clause, cIdx) => (
                <ClauseRow
                  key={cIdx}
                  clause={clause}
                  first={cIdx === 0}
                  canRemove={rule.clauses.length > 1}
                  disabled={disabled}
                  attributesListId={listId}
                  segments={segments}
                  envName={envName}
                  segmentsHref={segmentsHref}
                  ruleLabel={label}
                  onChange={(next) =>
                    update(rIdx, (r) => ({ ...r, clauses: r.clauses.map((c, i) => (i === cIdx ? next : c)) }))
                  }
                  onRemove={() => update(rIdx, (r) => ({ ...r, clauses: r.clauses.filter((_, i) => i !== cIdx) }))}
                />
              ))}
              <Button
                size="sm"
                variant="ghost"
                className="ml-7"
                disabled={disabled}
                onClick={() =>
                  update(rIdx, (r) => ({ ...r, clauses: [...r.clauses, { attribute: '', operator: 'eq', values: [] }] }))
                }
              >
                + Add condition
              </Button>
            </div>

            <div className="mt-3 border-t border-line pt-3 pl-7">
              <ServeEditor
                label="Then serve"
                idPrefix={`rule-${rule.id}`}
                value={rule.serve}
                variations={variations}
                disabled={disabled}
                onChange={(serve) => update(rIdx, (r) => ({ ...r, serve }))}
              />
            </div>
          </section>
        );
      })}
    </div>
  );
}

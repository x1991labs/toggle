'use client';

import * as Slider from '@radix-ui/react-slider';
import { Input, Segmented, Select } from '@x1991/ui';
import type { ServeSpec, Variation } from '@x1991/toggle-engine';
import { ROLLOUT_SCALE, twoWayRollout } from '@/lib/flag-describe';

const PRESETS = [0, 10, 25, 50, 100];

/** Percent of traffic the first variation gets in a two-way split. */
export function firstVariationPercent(serve: ServeSpec, variations: Variation[]): number {
  if (serve.kind === 'rollout') {
    const w = serve.weights.find((x) => x.variation === variations[0]?.key)?.weight ?? 0;
    return Math.round((w / ROLLOUT_SCALE) * 100);
  }
  return serve.variation === variations[0]?.key ? 100 : 0;
}

/**
 * What a rule (or everyone else) gets: one variation, or a percentage split
 * bucketed by user key so each user keeps their variation.
 */
export function ServeEditor({
  value,
  onChange,
  variations,
  disabled,
  idPrefix,
  label,
}: {
  value: ServeSpec;
  onChange: (next: ServeSpec) => void;
  variations: Variation[];
  disabled?: boolean;
  idPrefix: string;
  label: string;
}) {
  const twoWay = variations.length === 2;
  const pct = firstVariationPercent(value, variations);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-fg">{label}</span>
        {variations.length >= 2 ? (
          <Segmented
            size="sm"
            label={`${label}: one variation or a percentage`}
            value={value.kind}
            onChange={(kind) => {
              if (disabled || kind === value.kind) return;
              if (kind === 'variation') {
                onChange({ kind: 'variation', variation: variations[0]!.key });
              } else if (twoWay) {
                onChange(twoWayRollout(variations, 50));
              } else {
                const each = Math.floor(ROLLOUT_SCALE / variations.length);
                onChange({
                  kind: 'rollout',
                  bucketBy: 'key',
                  weights: variations.map((v, i) => ({
                    variation: v.key,
                    weight: i === 0 ? ROLLOUT_SCALE - each * (variations.length - 1) : each,
                  })),
                });
              }
            }}
            options={[
              { value: 'variation', label: 'One variation', disabled },
              { value: 'rollout', label: 'Percentage', disabled },
            ]}
          />
        ) : null}
      </div>

      {value.kind === 'variation' ? (
        <Select
          id={`${idPrefix}-variation`}
          aria-label={label}
          disabled={disabled}
          value={value.variation}
          onChange={(e) => onChange({ kind: 'variation', variation: e.target.value })}
        >
          {variations.some((v) => v.key === value.variation) ? null : (
            <option value={value.variation}>{value.variation} (no longer exists)</option>
          )}
          {variations.map((v) => (
            <option key={v.key} value={v.key}>
              {v.key} ({JSON.stringify(v.value)})
            </option>
          ))}
        </Select>
      ) : twoWay ? (
        <div className="space-y-3">
          <div className="flex justify-between gap-3 font-mono text-xs font-semibold tabular">
            <span>
              {variations[0]?.key}: {pct}%
            </span>
            <span>
              {variations[1]?.key}: {100 - pct}%
            </span>
          </div>
          <Slider.Root
            className="relative flex h-6 w-full touch-none select-none items-center"
            value={[pct]}
            max={100}
            step={1}
            disabled={disabled}
            aria-label={`${label}: percent who get ${variations[0]?.key}`}
            onValueChange={([next]) => {
              if (typeof next === 'number') onChange(twoWayRollout(variations, next));
            }}
          >
            <Slider.Track className="relative h-2 grow overflow-hidden rounded-full bg-sunken">
              <Slider.Range className="absolute h-full rounded-full bg-accent" />
            </Slider.Track>
            <Slider.Thumb
              aria-label={`${label}: percent who get ${variations[0]?.key}`}
              className="block h-[18px] w-[18px] cursor-grab rounded-full border-2 border-fg bg-raised shadow-sm data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45"
            />
          </Slider.Root>
          <div className="flex flex-wrap items-center gap-1.5">
            {PRESETS.map((p) => {
              const active = pct === p;
              return (
                <button
                  key={p}
                  type="button"
                  disabled={disabled}
                  onClick={() => onChange(twoWayRollout(variations, p))}
                  aria-pressed={active}
                  aria-label={`${p}% get ${variations[0]?.key}`}
                  className={`rounded-[var(--x-radius-sm)] border px-2.5 py-1 font-mono text-2xs font-medium tabular transition-colors disabled:opacity-45 ${
                    active
                      ? 'border-line-strong bg-selected text-fg'
                      : 'border-line bg-raised text-fg-2 hover:border-line-strong hover:text-fg'
                  }`}
                >
                  {p}%
                </button>
              );
            })}
            <span className="basis-full text-2xs text-fg-3 sm:ml-auto sm:basis-auto">
              Bucketed by user key, so each user keeps their variation
            </span>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {variations.map((v, i) => {
            const weight = value.weights.find((w) => w.variation === v.key)?.weight ?? 0;
            return (
              <div key={v.key} className="flex items-center gap-2">
                <label htmlFor={`${idPrefix}-w-${i}`} className="min-w-0 flex-1 truncate font-mono text-xs text-fg">
                  {v.key}
                </label>
                <div className="w-20 shrink-0">
                <Input
                  id={`${idPrefix}-w-${i}`}
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={100}
                  step={1}
                  className="text-right tabular"
                  disabled={disabled}
                  value={Math.round((weight / ROLLOUT_SCALE) * 100)}
                  onChange={(e) => {
                    const n = Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0)));
                    const weights = variations.map((x) => ({
                      variation: x.key,
                      weight: x.key === v.key ? n * 1000 : (value.weights.find((w) => w.variation === x.key)?.weight ?? 0),
                    }));
                    onChange({ kind: 'rollout', bucketBy: value.bucketBy ?? 'key', weights });
                  }}
                />
                </div>
                <span className="text-xs text-fg-3">%</span>
              </div>
            );
          })}
          {(() => {
            const total = value.weights.reduce((n, w) => n + w.weight, 0) / 1000;
            return total === 100 ? null : (
              <p className="text-xs text-bad">These add up to {total}%. Make them add up to 100%.</p>
            );
          })()}
        </div>
      )}
    </div>
  );
}

import { useMemo, useState } from 'react'
import { t } from '@/i18n'
import {
  calibratedReferenceWidth,
  type CalibrationPoint,
  type ReferencePlan,
} from '@/model/referencePlan'

interface Props {
  plan: ReferencePlan
  onApply: (width: number) => void
  onCancel: () => void
}

export function ReferencePlanCalibration({
  plan,
  onApply,
  onCancel,
}: Props) {
  const [points, setPoints] = useState<CalibrationPoint[]>([])
  const [distance, setDistance] = useState('')

  const image = useMemo(
    () => plan.image.toDataURL('image/png'),
    [plan.image],
  )

  const width = points.length === 2
    ? calibratedReferenceWidth(
        plan,
        points[0],
        points[1],
        Number(distance),
      )
    : null

  return (
    <div className="grid gap-3 rounded-xl border border-line p-3">
      <div className="text-sm font-semibold">
        {t('Calibrate scale')}
      </div>

      <p className="text-xs opacity-70">
        {t('Select two points with a known distance between them.')}
      </p>

      <div
        className="relative overflow-hidden rounded-lg"
        style={{ cursor: 'crosshair' }}
      >
        <img
          src={image}
          alt={t('Reference floor plan')}
          className="block w-full select-none"
          draggable={false}
          onClick={(event) => {
            const rect =
              event.currentTarget.getBoundingClientRect()

            const point = {
              x: (event.clientX - rect.left) / rect.width,
              y: (event.clientY - rect.top) / rect.height,
            }

            setPoints(previous =>
              previous.length >= 2
                ? [point]
                : [...previous, point],
            )
          }}
        />

        <svg
          className="pointer-events-none absolute inset-0 h-full w-full"
          viewBox={`0 0 ${plan.image.width} ${plan.image.height}`}
        >
          {points.length === 2 && (
            <line
              x1={points[0].x * plan.image.width}
              y1={points[0].y * plan.image.height}
              x2={points[1].x * plan.image.width}
              y2={points[1].y * plan.image.height}
              stroke="#6366f1"
              strokeWidth={3}
              vectorEffect="non-scaling-stroke"
            />
          )}

          {points.map((point, index) => (
            <circle
              key={index}
              cx={point.x * plan.image.width}
              cy={point.y * plan.image.height}
              r={plan.image.width * 0.015}
              fill={index === 0 ? '#22c55e' : '#6366f1'}
              stroke="white"
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
      </div>

      <p className="text-xs opacity-70">
        {points.length === 0
          ? t('Select the first point')
          : points.length === 1
            ? t('Select the second point')
            : t('Enter the actual distance')}
      </p>

      <label className="grid gap-1 text-xs">
        {t('Actual distance')} (m)

        <input
          type="number"
          min={0.01}
          step={0.01}
          value={distance}
          onChange={event => setDistance(event.target.value)}
          className="w-full rounded-lg border border-line bg-transparent p-2"
        />
      </label>

      {width !== null && (
        <p className="text-xs">
          {t('Reference width')}: {width.toFixed(2)} m
        </p>
      )}

      <button
        type="button"
        onClick={() => setPoints([])}
        className="rounded-lg border border-line p-2 text-xs"
      >
        {t('Reset points')}
      </button>

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg border border-line p-2 text-xs"
        >
          {t('Cancel')}
        </button>

        <button
          type="button"
          disabled={width === null}
          onClick={() => {
            if (width !== null) onApply(width)
          }}
          className="rounded-lg bg-indigo-600 p-2 text-xs text-white disabled:opacity-40"
        >
          {t('Apply scale')}
        </button>
      </div>
    </div>
  )
}
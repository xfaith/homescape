import { t } from '@/i18n'
import type { DetectionOptions, DetectionPreset } from '@/model/floorPlanDetection'
import { formatArea, formatLength, formatThickness, useUnits } from '@/model/units'

/** Every detection setting, for plans the simple adjustments cannot handle */
export function FloorPlanAdvanced({ preset, options, onChange: setOptions }: {
  preset: DetectionPreset
  options: DetectionOptions
  onChange: (change: (previous: DetectionOptions) => DetectionOptions) => void
}) {
  const units = useUnits()
  return (
  <div className="grid gap-3">
      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" checked={!!options.exteriorWindowsOnly}
          onChange={event => setOptions(previous => ({ ...previous, exteriorWindowsOnly: event.target.checked }))} />
        <span>{t('Prefer exterior windows')}<span className="block opacity-70">{t('Marks uncertain interior windows as repaired gaps instead. Disable for interior glazing.')}</span></span>
      </label>
      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" checked={!!options.neutralWallFilter}
          onChange={event => setOptions(previous => ({ ...previous, neutralWallFilter: event.target.checked }))} />
        <span>{t('Filter furniture colors')}<span className="block opacity-70">{t('Prefers dark neutral walls in furnished plans.')}</span></span>
      </label>
      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" checked={!!options.suppressDetachedObjects}
          onChange={event => setOptions(previous => ({ ...previous, suppressDetachedObjects: event.target.checked }))} />
        <span>{t('Suppress small detached objects')}<span className="block opacity-70">{t('Disable if the plan contains freestanding walls.')}</span></span>
      </label>
      {/* Wall Darkness threshold */}
      <label className="grid gap-1 text-xs">
        <div className="flex justify-between">
          <span>{t('Wall detection threshold')}</span>
          <span>{options.threshold}</span>
        </div>

        <input
          type="range"
          min={40}
          max={200}
          step={5}
          value={options.threshold}
          onChange={event => setOptions(previous => ({
            ...previous,
            threshold: Number(event.target.value),
          }))}
        />
      </label>
      {/* Window detection threshold */}
<label className="grid gap-1 text-xs">
  <div className="flex justify-between">
    <span>{t('Window detection threshold')}</span>
    <span>{options.windowThreshold}</span>
  </div>

  <input
    type="range"
    min={40}
    max={240}
    step={5}
    value={options.windowThreshold}
    onChange={event => setOptions(previous => ({
      ...previous,
      windowThreshold: Number(event.target.value),
    }))}
  />
</label>

      {/* Minimum wall length */}
      <label className="grid gap-1 text-xs">
        <div className="flex justify-between">
          <span>{t('Minimum wall length')}</span>
          <span>{formatLength(options.minWallLength, units)}</span>
        </div>

        <input
          type="range"
          min={0.3}
          max={2}
          step={0.05}
          value={options.minWallLength}
          onChange={event => setOptions(previous => ({
            ...previous,
            minWallLength: Number(event.target.value),
          }))}
        />
      </label>
      {/* Minimum wall thickness */}
<label className="grid gap-1 text-xs">
  <div className="flex justify-between">
    <span>{t('Minimum wall thickness')}</span>
    <span>
      {formatThickness(options.minWallThickness, units)}
    </span>
  </div>

  <input
    type="range"
    min={0.02}
    max={0.3}
    step={0.01}
    value={options.minWallThickness}
    onChange={event => setOptions(previous => ({
      ...previous,
      minWallThickness: Number(event.target.value),
    }))}
  />
</label>

      {/* Doorway gap */}
      <label className="grid gap-1 text-xs">
        <div className="flex justify-between">
          <span>{t('Maximum doorway gap')}</span>
          <span>{formatLength(options.maxDoorGap, units)}</span>
        </div>

        <input
          type="range"
          min={0}
          max={2.5}
          step={0.1}
          value={options.maxDoorGap}
          onChange={event => setOptions(previous => ({
            ...previous,
            maxDoorGap: Number(event.target.value),
          }))}
        />
      </label>
      {/* Maximum window gap */}
<label className="grid gap-1 text-xs">
  <div className="flex justify-between">
    <span>{t('Maximum window gap')}</span>

    <span>
      {formatLength(options.maxWindowGap, units)}
    </span>
  </div>

  <input
    type="range"
    min={0}
    max={6}
    step={0.1}
    value={options.maxWindowGap}
    onChange={event => setOptions(previous => ({
      ...previous,
      maxWindowGap: Number(event.target.value),
    }))}
  />
</label>

{/* Maximum wall repair gap */}
<label className="grid gap-1 text-xs">

  <div className="flex justify-between">
    <span>
      {t('Maximum wall repair gap')}
    </span>

    <span>
      {formatThickness(options.maxRepairGap, units)}
    </span>
  </div>

  <input
    type="range"
    min={0}
    max={0.30}
    step={0.01}
    value={options.maxRepairGap}
    onChange={event => setOptions(previous => ({
      ...previous,
      maxRepairGap: Number(event.target.value),
    }))}
  />

</label>

      <label className="grid gap-1 text-xs">
        <div className="flex justify-between">
          <span>{t('Hatch gap closing radius')}</span>
          <span>{options.hatchRadius} px</span>
        </div>
        <input
          type="range"
          min={0}
          max={6}
          step={1}
          value={options.hatchRadius}
          onChange={event => setOptions(previous => ({
            ...previous,
            hatchRadius: Number(event.target.value),
          }))}
        />
        <p className="opacity-70">
          {t('Fills small gaps in patterned walls before detection. Keep at zero for solid walls.')}
        </p>
      </label>

      {/* Minimum room area */}
      {preset === 'hatched' && (
        <label className="flex items-start gap-2 text-xs">
          <input type="checkbox" checked={!!options.hatchNoiseFilter}
            onChange={event => setOptions(previous => ({ ...previous, hatchNoiseFilter: event.target.checked }))} />
          <span>{t('Suppress hatch drawing noise')}
            <span className="block opacity-70">{t('Reduces thin annotation and furniture strokes. Disable if thin walls are missing.')}</span>
          </span>
        </label>
      )}
      <label className="grid gap-1 text-xs">
        <div className="flex justify-between">
          <span>{t('Minimum room area')}</span>
          <span>{formatArea(options.minRoomArea, units, 1)}</span>
        </div>

        <input
          type="range"
          min={0.5}
          max={5}
          step={0.5}
          value={options.minRoomArea}
          onChange={event => setOptions(previous => ({
            ...previous,
            minRoomArea: Number(event.target.value),
          }))}
        />
      </label>
  </div>
  )
}

import { activeLevel, useLayout } from '@/model/layoutStore'
import { useReferencePlan, type GuideStep } from '@/model/referencePlan'

/** Shows a step of the floor plan guide and its large surface */
export const openStep = (key: string, step: GuideStep) => useReferencePlan.getState().update(key, { step, open: true })

export const useFloorEmpty = () => useLayout(s => {
  const level = activeLevel(s)
  return Boolean(level && !level.rooms.length && !level.items.length)
})

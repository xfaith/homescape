import { useEffect, useMemo } from 'react'
import * as THREE from 'three'

import {
  activeHomeId,
  activeLevel,
  useLayout,
} from '@/model/layoutStore'

import {
  referenceKey,
  useReferencePlan,
  type ReferencePlan,
} from '@/model/referencePlan'

import { useView } from './camera'

function ReferenceImage({
  plan,
}: {
  plan: ReferencePlan
}) {
  const texture = useMemo(() => {
    const tex = new THREE.CanvasTexture(plan.image)

    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4

    return tex
  }, [plan.image])

  useEffect(
    () => () => texture.dispose(),
    [texture],
  )

  const depth = plan.width / plan.aspect

  return (
    <group
      position={[plan.x, 0.025, plan.z]}
      rotation-y={
        (plan.rotation * Math.PI) / 180
      }
    >
      <mesh
        rotation-x={-Math.PI / 2}
        renderOrder={1}
        raycast={() => {}}
      >
        <planeGeometry
          args={[plan.width, depth]}
        />

        <meshBasicMaterial
          map={texture}
          transparent
          opacity={plan.opacity}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>
    </group>
  )
}

export function ReferencePlanLayer() {
  const homeId = useLayout(activeHomeId)

  const levelId = useLayout(
    (s) => activeLevel(s)?.id,
  )

  const mode = useLayout((s) => s.mode)

  const planView = useView((s) => s.plan)

  const key = levelId
    ? referenceKey(homeId, levelId)
    : ''

  const plan = useReferencePlan(
    (s) => s.plans[key],
  )

  if (
    mode !== 'edit' ||
    !planView ||
    !plan?.visible
  ) {
    return null
  }

  return <ReferenceImage plan={plan} />
}
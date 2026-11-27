# 2D floor-plan workspace

The 2D workspace is a presentation layer over the existing reference-image detection workflow. It occupies the scene area while detection and generation settings remain in the inspector.

## State ownership

- `model/referencePlan.ts` owns decoded reference images and their physical placement.
- `model/floorPlanEditor.ts` owns temporary per-home/per-level correction sessions: detected rooms, the corrected mask, tools, undo history and generation options.
- `model/floorPlanDetection.ts` performs raster detection and applies boundary edits.
- `model/floorPlanImport.ts` converts corrected regions and opening masks into native rooms and items.
- `ui/FloorPlanWorkspace.tsx` owns only viewport presentation state such as pan, zoom and overlay visibility.
- Correction tools, brush width, snapping and the overlay legend live in that workspace. The inspector keeps detection/generation settings and room details, avoiding duplicate controls.

A session's `workspaceOpen` flag is remembered for when its floor is shown again, but only `activeWorkspace` (set while the panel that owns the workspace is mounted) hides the 3D toolbars and turns off the app's global shortcuts (`App.tsx > useShortcuts`, `floorPlanWorkspaceActive`). Switching floor or home unmounts the panel and releases it, so the 3D editor is never left hidden behind nothing.

Recalibrating the reference remounts the panel. Corrections are normalized, so they stay; `referenceWidth` records the width they were detected at and `rescaleDetectedRooms` brings room sizes up to date. The panel then suggests detecting again, because detection thresholds are in metres.

Reference images are checked before decoding: `referencePlan.ts > imageHeaderSize` reads the PNG or JPEG header and refuses images over 40 megapixels or 16384 px per side (a small, highly compressed file could otherwise take gigabytes to decode).

Reference images and correction sessions are intentionally not persisted. They survive changing inspector content and switching between 2D and 3D during the current page session. Generating the native layout remains the durable operation.

## Coordinate invariant

Boundary edits and detected regions use normalized image coordinates, with `(0, 0)` at the image's upper-left and `(1, 1)` at its lower-right. The reference width, aspect ratio, center and rotation determine their X/Z world mapping.

Fit-to-view, cursor-centered zoom and pan change only a `ViewportTransform`. They must not modify reference placement or correction coordinates. Shared conversions live in `model/floorPlanCoordinates.ts` and are used by both the workspace and generated-geometry preview.

The workspace overlay and the generated preview both use a 1000-unit width and a `1000 / aspect` height. Detected `regionPath`s are written in a 1000 × 1000 space, so the workspace draws them with `scale(1, height / 1000)`; labels and strokes are placed in the board's own proportions and are not stretched on wide or tall plans. Normalized image Y coordinates must be scaled by that preview height, not by 1000, otherwise the lower portion of non-square plans is clipped.

## Interaction

- The wheel zooms around the cursor (a non-passive listener: React's own wheel handler cannot prevent page zoom). On touch, two fingers pinch-zoom and pan; one finger pans in Select mode once it moves 8 px, so a tap still selects a room.
- The hand tool, middle mouse button, right mouse button, or holding Space pans.
- Tool keys: V select, W wall, O outdoor boundary, D door, G wall opening (gap), N window, B virtual boundary, E erase. Keys are ignored while typing in a field, so the inspector's text inputs keep spaces and their own undo.
- A click without a drag adds no correction.
- Detection after Detect rooms or a correction runs after the busy state is painted (`aria-busy` on the workspace); failures are reported in the inspector.
- Select chooses a detected room; room actions remain in the inspector.
- Wall, door, wall-opening, window, virtual-boundary and erase strokes are passed to the existing detector.
- Outdoor boundary strokes are physical enclosure edges. A closed lime boundary creates a detected region classified as a roofless patio by default; Room actions can change it to garden or lawn.
- `Ctrl/Cmd+Z` restores the previous correction snapshot.
- Escape first cancels a stroke in progress, then works like **Return to 3D**, which hides the workspace without clearing its session.
- Preparing the generated geometry automatically opens a central review surface while leaving generation settings in the inspector. The review surface supports fit, wheel/button zoom and drag-to-pan, and draws each hinged door's selected swing direction.

## Generated-plan review

The central review surface has four coordinate-aligned layers: the reference image, corrected detection mask, generated native geometry, and a combined comparison. These layers share the reference aspect ratio and image-to-world transform, so switching layers does not introduce a visual offset.

Generated doors are selectable before committing the native layout. The inspector can change a selected door between hinged and doorless-opening types, adjust its supported width, select its hinge, and choose inward or outward swing. Each change creates a new preview value and passes through the native `checkItem` placement rules; rejected changes leave the prior preview untouched. These adjustments affect generation only and do not rewrite the corrected detection mask.

`model/floorPlanReview.ts` produces the readiness report. Structural errors such as overlapping rooms or invalid generated door placement disable generation. Detection uncertainty, including rejected or unmatched opening candidates and incomplete virtual-boundary matches, remains a warning so the user can review it without being blocked. Generation always commits the exact reviewed preview.

A standard 1 m indoor door requires at least 1.3 m of shared wall, including corner clearance. Automatic standard-door placement uses this minimum. The readiness report warns about shorter shared segments so the user can choose an adaptive narrow door or a doorless wall opening without silently distorting room geometry.

## Door placement

Automatic hinged-door placement evaluates the detected doors as a group. At tight junctions it searches the available in/out swing combinations and may revise an earlier door's direction so a later door can fit. Only hinged doors within 3 m of the new door take part (doors further away cannot share a swing area) and the search has a fixed budget, so large plans cannot trigger an exponential search.

A door candidate wider than any hinged door (over 1.3 m) becomes a sliding glass door on an exterior wall, or a doorless wall opening on an interior wall, before the standard 1 m hinged door is tried. Narrower hinged doors (adaptive widths) need only their own width plus clearance, not the 1.3 m standard wall, so they can fill the short shared walls the readiness report warns about. The generated-door editor offers Hinged, Sliding glass and Wall opening. Room containment and the normal native placement rules still validate every result; adaptive widths and doorless-opening fallbacks remain separate later options.

Manual wall-opening strokes are encoded separately from detected door candidates. They remain barriers during room detection, appear yellow in the correction and generation previews, and import directly as native `door` items with `variant: "opening"`. Because they express explicit user intent, they do not depend on automatic-door placement being enabled or on its strict-candidate filter.

## Detection diagnostics

Regions the detector drops as too small, too narrow or too irregular (fill under 45% of their box) are counted (`DetectionResult.skippedRegions`, specks under 0.3 m² excluded) and the inspector suggests lowering Minimum room area or splitting them with a virtual boundary.

The inspector reports raw door, window and manual wall-opening component counts immediately after detection. The generated preview records an outcome for every enabled candidate. Rejected and filtered candidates are marked on the plan and list their image-relative location, measured size, and one of these causes: invalid shape/size, strict ambiguity filtering, no compatible generated wall, overlap with an accepted opening, or native clearance/door-swing failure.

## Outdoor spaces

Detected regions can be classified in Room actions as indoor, patio, garden or lawn. Outdoor names in the app's languages (garden, jardín, bahçe, balcony, terraza, rasen...) are inferred when a room is renamed, matched on Unicode word edges, and the explicit selector remains authoritative. Patio uses paving; garden and lawn use grass. All three generate using Homescape's native open `garden` room type, so they have no walls or roof while an adjacent indoor room retains its exterior wall.

Generation still refuses to replace a non-empty level. A successful generation uses the current corrected rooms and mask, commits the resulting native layout, hides the reference plane, exits top-down plan mode and frames the home with the normal angled 3D camera.

Scale calibration supports 50% to 600% zoom. Buttons zoom around the viewport center; Ctrl/Cmd plus the wheel zooms around the cursor, while normal scrolling pans the enlarged image. Calibration points remain normalized to the original image at every zoom level.

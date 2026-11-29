# 2D floor-plan workspace

The 2D workspace is a presentation layer over the existing reference-image detection workflow. It occupies the scene area while detection and generation settings remain in the inspector.

## State ownership

- `model/referencePlan.ts` owns decoded reference images, their physical placement, where their scale comes from (`scaleSource`) and the measured lines.
- `model/floorPlanCalibration.ts` owns the scale math and `applyReferenceScale`, the only way to change a reference's scale.
- `model/units.ts` owns the meters or feet setting, and the display and reading of lengths.
- `model/floorPlanEditor.ts` owns temporary per-home/per-level correction sessions: detected rooms, the corrected mask, tools, undo history and generation options.
- `model/floorPlanDetection.ts` performs raster detection and applies boundary edits.
- `model/floorPlanImport.ts` converts corrected regions and opening masks into native rooms and items.
- `ui/FloorPlanWorkspace.tsx` owns only presentation state such as overlay visibility; `ui/ScaleCalibration.tsx` is the calibration surface. Both pan, zoom and pinch through `ui/useFloorPlanViewport.ts`.
- Correction tools, brush width, snapping and the overlay legend live in that workspace. The inspector keeps detection/generation settings and room details, avoiding duplicate controls.

A session's `workspaceOpen` flag is remembered for when its floor is shown again, but only `activeWorkspace` (set while the panel that owns the workspace is mounted) hides the 3D toolbars and turns off the app's global shortcuts (`App.tsx > useShortcuts`, `floorPlanWorkspaceActive`). Switching floor or home unmounts the panel and releases it, so the 3D editor is never left hidden behind nothing.

A new scale remounts the panel. Corrections are normalized, so they stay; `applyReferenceScale` rescales everything in the session that is in metres in the same step (`rescaleSession`: room sizes, painted stroke thickness, undo steps). `detectedScale` records the scale of the last detection, also per undo step. While it differs from the reference's scale the panel asks to detect again, because detection thresholds are in metres. Every uploaded image gets a new `id`, and its old session is removed in the same step, so corrections never reach another image.

Reference images are checked before decoding: `referencePlan.ts > imageHeaderSize` reads the PNG or JPEG header and refuses images over 40 megapixels or 16384 px per side (a small, highly compressed file could otherwise take gigabytes to decode).

Reference images and correction sessions are intentionally not persisted. They survive changing inspector content and switching between 2D and 3D during the current page session. Generating the native layout remains the durable operation.

The large surfaces are portals in `document.body`, outside the app element that carries the theme, so each sets `data-night` itself.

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

## Scale

Every metre-based detection threshold depends on the scale, so detection stays disabled until the user calibrates, types the reference width or explicitly accepts the estimated one (`scaleSource` 'none' until then). The width field is applied on Enter or when it loses focus, never while typing.

Calibration opens on the large surface (a portal above the phone sheet) and takes one to five lines (`MAX_MEASUREMENTS`):

- Lines are drawn with two clicks or a drag. A line within 4 degrees of straight straightens; Shift forces it. While drawing, existing lines let presses through, so the next line can start at the same corner; otherwise their ends can be dragged or moved with the arrow keys (one image pixel, Shift ten). A magnifier shows the exact point on the far side of the plan. A pinch between two taps keeps the first point.
- The width is a least squares fit, `sum(length x span) / sum(span x span)`, so longer lines weigh more. Spans use the same proportions as the image-to-world transform. Each line shows how far it is off: up to 2% is good, up to 5% asks for a check, above that the lines do not agree. A single line is marked as unchecked. Disagreement warns but does not block.
- With three or more lines, the one line whose removal makes the others agree is pointed out.
- When horizontal and vertical lines agree among themselves but differ from each other by 3 to 25%, the image is probably stretched. "Correct image and apply" redraws it with the right proportions (`reshapeImage`) because the detector uses one metres-per-pixel value for both directions. Normalized points stay valid. A larger difference is treated as a wrong length.
- When the scale cannot be applied, the reason is shown next to the disabled button.
- Escape drops the line being drawn, leaves drawing or clears the selection, and closes calibration only when nothing changed. Cancel discards. While calibrating, the detection panel is hidden but stays mounted (`suspended`), so cancelling keeps a reviewed preview.

## Units

Everything is stored, computed and exported in metres; only display and typing change. The choice (Automatic, Meters, Feet) is kept per device in `homescape-units`. Automatic uses Home Assistant's length setting (`HaSource.lengthUnit`, the read-only `get_config` command), else the first browser language that names a region (a bare `en` says nothing), else metres.

`parseLength` reads `12' 6"`, `12'-6 1/2"`, `12ft 6in`, `12.5 ft`, `150 in`, `3.81 m`, `381 cm` and `3,81`. A typed unit wins; a bare number is metres or decimal feet. Anything unclear is refused rather than guessed. `LengthField` shows the value in the other unit, so a wrong unit is easy to spot. Feet and inches are rounded to half an inch for display only, and a field that was not edited never writes its rounded text back.

Units cover the floor plan tools so far. Room labels, the build bar and item cards still show metres.

# Homescape development guidance

## Repository safety

- Preserve existing working-tree changes. Never replace local work with upstream files.
- Do not commit, push, merge or rewrite history unless the user explicitly approves it.
- Keep Home Assistant access read-only during automated development. A person performs live service-call tests.

## Validation

- Run `npm run typecheck`, `npm run lint`, `npm run i18n:check` and `npm run build` for application changes.
- Run the focused `check:*` scripts for the affected feature and the aggregate checks when practical.
- Browser checks expect `npm run dev` on port 5190 unless `HOMESCAPE_URL` is provided.

## Floor-plan architecture

- Reference images and correction sessions are keyed by home and level and saved as drafts in the browser (IndexedDB). Never relax the data safety rules in `docs/floor-plan-workspace.md`: no write before a successful read, never overwrite unreadable, newer or another tab's data, and check everything that is read back.
- Detection runs in a worker: no browser functions in the code it uses. Check the image revision and the scale before using a result.
- Detecting again must keep the user's corrections, be one undo step and replace nothing until it succeeded.
- Keep detection in `model/floorPlanDetection.ts` and native layout conversion in `model/floorPlanImport.ts`, with their steps in the files they use, and presentation in `ui/`. Write and read mask colors only in `model/floorPlanMask.ts`.
- What is found on a plan beyond rooms, doors and windows is only a suggestion (`model/floorPlanSuggestions.ts`): add it only when the user asks.
- Keep generated-door edits and pre-generation validation in `model/floorPlanReview.ts`; UI controls must not duplicate native placement rules.
- Store corrections in normalized image coordinates. Viewport fit, pan and zoom must never alter image-to-world geometry.
- Use `model/floorPlanCoordinates.ts` for image/world/viewport transforms; do not duplicate those formulas in UI code.
- Positions of generated walls come from `model/floorPlanLines.ts`, not from the import's grid. Home Assistant areas come from `model/floorPlanAreas.ts`: suggest one only when there is exactly one good answer.
- Load PDF.js only through a dynamic import of `model/floorPlanPdf.ts`. Never add its viewer, scripting or XFA, and never let it load anything that is not in the file's own list.
- Never put any part of an SVG file into the page. Only draw the copy made by `model/floorPlanSvg.ts` as an image, and allow new elements one by one.
- Measure detection changes with `npm run bench:floor-plan` (docs/floor-plan-workspace.md). Choose values with the tuning group and real plans only; `--set test` only confirms a finished change.
- Generation must consume the corrected mask and room set, protect non-empty levels, and remain one layout-history operation.
- Preserve narrow doors, adaptive door widths, fixed exterior windows, virtual boundaries and outdoor-boundary classification when changing imports.

## Code style

- Follow `CLAUDE.md`: strict TypeScript, type-only imports, single quotes, no semicolons, and no unrelated formatting.
- UI text is English source text wrapped in the i18n helpers.
- Prefer focused components and pure geometry functions over component-local algorithms.

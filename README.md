# MARKPRO

Offline-first objective examination marking workspace.

## Included in this source package
- Next.js + TypeScript application shell
- Local IndexedDB storage using Dexie
- Examination creation and answer-key entry (A–J)
- Multiple image/PDF file selection and batch queue
- Student identity and answer review interface
- Deterministic score calculation
- Results dashboard and Excel/PDF export
- Responsive dark interface

## Run locally
Requires Node.js 20.9 or later.

```bash
npm install
npm run dev
```

Open http://localhost:3000.

## Build
```bash
npm run build
```

## Important scope and recognition status
This package is a functional local-first application foundation, not a completed universal OMR scanner.

The upload workflow currently queues answer-sheet files and lets a teacher enter/verify the detected answers in the review interface. It does **not** yet automatically recognize arbitrary school answer-sheet layouts, bubbles, circles, or ticks. Reliable recognition requires a calibrated layout/mark-detection pipeline and validation against real samples from the schools that will use MARKPRO.

PDF files are currently stored in the review queue; multi-page PDF rendering and automatic extraction are not yet implemented. Cloud sync, shared user accounts, and school-wide multi-user access are not included. All records are stored in the current browser's IndexedDB and can be lost if browser storage is cleared. Export results regularly.

## Suggested next engineering milestone
Implement the OMR calibration workflow:
1. Render uploaded PDF pages to images.
2. Let the teacher identify page boundaries and answer regions.
3. Configure question rows and option columns for that sheet template.
4. Detect filled regions using OpenCV.js.
5. Flag ambiguous/multiple marks for human review.
6. Validate using representative answer-sheet samples before enabling automatic batch scoring.

## Privacy
Files and records are stored locally in the browser in this build. Do not treat browser storage as a permanent backup.

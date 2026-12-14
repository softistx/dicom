---
'@softistx/dicom-viewer': minor
---

Remaster the viewer UI. The toolbar, slice row, study panel and error card use `@softistx/material` controls (icon buttons with tooltips and a clear pressed state, a Slider, Tabs, responsive mode buttons). On a phone the series panel opens in a bottom sheet and the secondary tools fold into a "More tools" sheet, with 44 px targets. New optional message `moreTools`. The public props and events are unchanged.

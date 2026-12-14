---
'@softistx/dicom-viewer': minor
---

Remaster the viewer UI on `@softistx/material` 3.437.0 (the new peer floor): a docked Toolbar with a "More tools" overflow, ListTile rows, Badge, EmptyState, ErrorState and Skeleton states, material icons (mount `IconSpritesProvider` with served sprites; see the README). On a phone the image takes the screen: a chip on the image opens the studies in a sheet and the slice slider is a thin bar under the image. New optional `chrome="dark"` prop and `moreTools` message. The public props and events are otherwise unchanged. `img-src` no longer needs `data:`. Key images are a fourth panel tab ("Image N" rows) instead of a stacked section; new messages `emptyTitle`, `unavailableDescription`, `keyImages`, `noKeyImages`.

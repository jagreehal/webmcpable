---
'webmcpable': patch
---

`unmount()` now stops a `mount()` or `revalidate()` still in progress, so React StrictMode registers each tool once and logs nothing. A registration that `unmount()` withdraws lets `mount()` resolve, and a real refusal such as a duplicate name still rejects it.

# Docs shader review

Numbers are capture indices within the test. The three count columns use the original checker. The second includes annotation results. A blank change list means the checker already accepted the shader or record. The four bold entries change arithmetic. Other changes preserve the result in these pipelines, including automatic host allocations. See REPORT.md for the qualifications and final-apps-audit.json for the full keys.

| Example | Equivalent modules | Different or annotation | Equivalent records | Changes by index |
| --- | ---: | ---: | ---: | --- |
| 3d-fish | 0 | 3 | 0 | 0 — workgroup size<br>1 — default case, explicit f32 in concrete context<br>2 — workgroup size, explicit f32 in concrete context |
| appjs-venue | 2 | 7 | 0 | 2, 7 — input field order, auto vertex location, annotation<br>3 — annotation<br>4, 8 — input field order<br>5 — discard terminator, input field order, annotation<br>6 — input field order, auto vertex location |
| ascii-filter | 1 | 0 | 0 | — |
| background-segmentation-session-switch | 0 | 0 | 0 | No captures |
| blur | 1 | 1 | 0 | 0 — workgroup size, index suffix |
| boids | 1 | 1 | 0 | 1 — workgroup size, explicit f32 in concrete context |
| box-raytracing | 0 | 1 | 0 | 0 — **std-ops changes f32** (discard terminator, precision: gamma) |
| camera-thresholding | 0 | 1 | 0 | 0 — annotation |
| caustics | 1 | 0 | 0 | — |
| chroma-keying | 0 | 1 | 0 | 0 — annotation |
| circles | 0 | 1 | 0 | 0 — concrete i32 multiplier, entry parameter order, annotation |
| clouds | 3 | 0 | 0 | — |
| confetti | 0 | 2 | 0 | 0 — workgroup size<br>1 — input field order, auto vertex location |
| cubemap-reflection | 2 | 1 | 0 | 0 — workgroup size, index suffix, pointer identity, unrolled constant index |
| disco | 13 | 0 | 19 | — |
| dispatch | 2 | 7 | 0 | 0, 1, 2, 5, 6, 7, 8 — workgroup size |
| fire-text | 6 | 3 | 0 | 3, 4, 5 — annotation |
| fluid-double-buffering | 1 | 3 | 0 | 0 — workgroup size<br>2, 3 — workgroup size, index suffix, f32 return literal, explicit f32 in concrete context |
| fluid-with-atomics | 1 | 2 | 0 | 0 — workgroup size<br>1 — workgroup size, annotation |
| function-visualizer | 2 | 3 | 0 | 0, 1, 2 — workgroup size |
| game-of-life | 5 | 2 | 0 | 0 — workgroup size<br>1 — explicit f32 in concrete context |
| global-wind-map | 1 | 1 | 0 | 1 — entry parameter order |
| gradient-tiles | 1 | 0 | 0 | — |
| gravity | 5 | 1 | 0 | 3 — discard terminator |
| image-tuning | 1 | 0 | 0 | — |
| increment | 0 | 1 | 0 | 0 — workgroup size |
| jelly-knob-lifecycle | 2 | 1 | 0 | 0 — index suffix, decimal point, f32 return literal, explicit f32 in concrete context |
| jelly-slider | 2 | 2 | 0 | 0 — **std-ops changes f32** (index suffix, f32 return literal, explicit f32 in concrete context, same f32 value, precision: edgeContrib, annotation)<br>3 — workgroup size |
| jelly-switch | 2 | 1 | 0 | 0 — **std-ops changes f32** (index suffix, explicit f32 in concrete context, precision: groundRoundness) |
| jump-flood-distance | 0 | 4 | 0 | 0, 1, 2 — workgroup size<br>3 — annotation |
| jump-flood-voronoi | 1 | 2 | 0 | 0 — workgroup size, annotation<br>2 — workgroup size |
| lines-combinations | 0 | 1 | 0 | 0 — entry parameter order, explicit f32 in concrete context |
| liquid-glass | 2 | 1 | 0 | 2 — index suffix |
| log-test | 2 | 12 | 0 | 0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 13 — workgroup size<br>7 — workgroup size, catch-all binding order |
| matrix-multiplication | 1 | 0 | 0 | — |
| mnist-inference | 6 | 0 | 0 | — |
| oklab | 0 | 1 | 0 | 0 — explicit f32 in concrete context |
| perlin-noise | 1 | 1 | 0 | 0 — single compute entry name |
| phong-reflection | 1 | 0 | 0 | — |
| point-light-shadow | 2 | 1 | 0 | 1 — entry parameter order |
| probability | 26 | 0 | 0 | — |
| radiance-cascades-drawing | 2 | 31 | 0 | 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31 — workgroup size, index suffix |
| ray-marching | 0 | 1 | 0 | 0 — f32 return literal, ordered struct evaluation, explicit f32 in concrete context |
| react-confetti | 1 | 1 | 0 | 0 — workgroup size |
| ripple-cube | 3 | 8 | 0 | 2, 5, 6, 7, 8, 9 — workgroup size<br>3 — explicit f32 in concrete context, annotation<br>4 — workgroup size, index suffix, explicit f32 in concrete context |
| shifting-gradient | 0 | 1 | 0 | 0 — explicit f32 in concrete context |
| simple-shadow | 2 | 0 | 0 | — |
| slime-mold-3d | 2 | 2 | 0 | 0 — workgroup size<br>3 — workgroup size, decimal point |
| slime-mold | 3 | 1 | 0 | 0 — workgroup size |
| smoky-triangle | 1 | 1 | 0 | 1 — annotation |
| sort | 5 | 1 | 0 | 0 — pointer identity |
| spinning-triangle | 0 | 1 | 0 | 0 — index suffix, explicit f32 in concrete context, annotation |
| square | 1 | 0 | 0 | — |
| stable-fluid | 10 | 0 | 0 | — |
| stencil | 0 | 2 | 0 | 0, 1 — annotation |
| tgsl-parsing-test | 0 | 1 | 0 | 0 — workgroup size, index suffix, fold constant equality |
| tonemapping | 0 | 1 | 0 | 0 — **std-ops changes f32** (default case, explicit f32 in concrete context, precision: startCompression) |
| triangle | 0 | 1 | 0 | 0 — annotation |
| two-boxes | 1 | 0 | 0 | — |
| uniformity | 1 | 6 | 0 | 1, 2, 3, 4, 5, 6 — workgroup size |
| vaporrave | 1 | 1 | 0 | 1 — catch-all binding order |
| wgsl-resolution | 0 | 1 | 0 | 0 — workgroup size, pointer identity |
| xor-dev-centrifuge-2 | 1 | 0 | 0 | — |
| xor-dev-runner | 1 | 0 | 0 | — |

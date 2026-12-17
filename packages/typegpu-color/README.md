<div align="center">

# @typegpu/color

</div>

A set of color helper functions for use in WebGPU/TypeGPU apps.

- Hex color parsing at compile time: `hexToRgb`, `hexToRgba`, `hexToOklab`
- sRGB, HSV, Oklab and YCbCr conversions, with configurable Oklab gamut clipping
- Tonemapping operators: `aces`, `hable`, `reinhard`, `neutral`

```ts
import { tgpu, d, std } from 'typegpu';
import { hexToRgb, oklabToRgb, rgbToOklab } from '@typegpu/color';

const mainFragment = tgpu.fragmentFn({
  in: { uv: d.vec2f },
  out: d.vec4f,
})(({ uv }) => {
  // A perceptually even gradient, mixed in the Oklab color space
  const magenta = rgbToOklab(hexToRgb('#FF00FF'));
  const lime = rgbToOklab(hexToRgb('#00FF00'));
  return d.vec4f(oklabToRgb(std.mix(magenta, lime, uv.x)), 1);
});
```

Read more in the [documentation](https://docs.swmansion.com/TypeGPU/ecosystem/typegpu-color/).

## TypeGPU is created by Software Mansion

[![swm](https://logo.swmansion.com/logo?color=white&variant=desktop&width=150&tag=typegpu-github 'Software Mansion')](https://swmansion.com)

Since 2012 [Software Mansion](https://swmansion.com) is a software agency with
experience in building web and mobile apps. We are Core React Native
Contributors and experts in dealing with all kinds of React Native issues. We
can help you build your next dream product –
[Hire us](https://swmansion.com/contact/projects?utm_source=typegpu&utm_medium=readme).

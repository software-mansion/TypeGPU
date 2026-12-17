import { disabledExtensionProbe, extensionsSlot } from '../core/resolve/effects.ts';
import { comptime } from '../core/function/comptime.ts';
import { getResolutionCtx } from '../execMode.ts';
import { type WgslEnableExtension, wgslEnableExtensions } from '../wgslExtensions.ts';

export const extensionEnabled = /* @__PURE__ */ comptime(
  (extensionName: WgslEnableExtension): boolean => {
    const resolutionCtx = getResolutionCtx();
    if (!resolutionCtx) {
      throw new Error(
        "Functions using `extensionEnabled` cannot be called directly. Either generate WGSL from them, or use tgpu['~unstable'].simulate(...)",
      );
    }

    if (typeof extensionName !== 'string' || !wgslEnableExtensions.includes(extensionName)) {
      throw new Error(
        `extensionEnabled has to be called with a string literal representing a valid WGSL extension name. Got: '${extensionName}'`,
      );
    }

    const enabled = resolutionCtx.readSlot(extensionsSlot).includes(extensionName);
    if (!enabled) resolutionCtx.report(disabledExtensionProbe, extensionName);
    return enabled;
  },
);

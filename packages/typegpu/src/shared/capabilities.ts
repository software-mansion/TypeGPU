const flags = /*#__PURE__*/ new Map<CapabilityKey, boolean>();

const $CAPABILITY = {
  __TYPEGPU_CAPABILITIES__: {
    get codegen() {
      return flags.get('codegen') ?? true;
    },
  },
};

export type CapabilityKey = keyof (typeof $CAPABILITY)['__TYPEGPU_CAPABILITIES__'];
export const CAPABILITY = $CAPABILITY['__TYPEGPU_CAPABILITIES__'];
